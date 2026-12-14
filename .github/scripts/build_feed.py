#!/usr/bin/env python3
"""Build and sign the complete x86_64 APK feed in the ImmortalWrt SDK."""

from __future__ import annotations

import json
import os
import shutil
import subprocess
from pathlib import Path

SOURCE = Path("/feed")
PREVIOUS = Path("/baseline")
ARTIFACTS = Path("/artifacts")
OUTPUT = Path("bin/packages/x86_64/packages_ci")
APK = "staging_dir/host/bin/apk"


def output(*command: str) -> str:
    return subprocess.check_output(command, text=True).strip()


def build_inputs() -> str:
    revisions = [os.environ["SDK_REF"]]
    for git_dir in sorted(Path("feeds").glob("*/.git")):
        feed = git_dir.parent
        if feed.name != "packages_ci":
            revisions.append(f"{feed.name} {output('git', '-C', str(feed), 'rev-parse', 'HEAD')}")
    return "\n".join(revisions) + "\n"


def source_packages() -> dict[str, set[str]]:
    packages: dict[str, set[str]] = {}
    for line in Path("feeds/packages_ci.index").read_text().splitlines():
        if line.startswith("Source-Makefile: "):
            makefile = Path(line.split()[1]).relative_to("feeds/packages_ci")
            names = packages.setdefault(makefile.parent.as_posix(), set())
        elif line.startswith("Package: "):
            names.add(line.split()[1])
    return packages


def published_packages(inputs: str, sources: set[str]) -> tuple[set[str], list[Path]] | None:
    """Return changed source directories and the published APKs to retain."""
    sha = os.environ.get("BASELINE_SHA")
    recorded = PREVIOUS / "build-inputs"
    index = PREVIOUS / "packages.adb"
    if not sha or not recorded.is_file() or not index.is_file() or recorded.read_text() != inputs:
        return None
    if subprocess.run(["git", "-C", SOURCE, "merge-base", "--is-ancestor", sha, "HEAD"]).returncode:
        return None

    old = json.loads(output(APK, "adbdump", "--format", "json", str(index)))["packages"]
    published = {
        PREVIOUS / f"{pkg['name']}-{pkg['version']}.apk": Path(pkg["origin"]).relative_to(SOURCE).as_posix()
        for pkg in old
    }
    known = sources | set(published.values())
    changes = output(
        "git", "-C", str(SOURCE), "diff", "--name-only", "--no-renames", "-z", sha, "HEAD", "--",
        ".github/scripts", ".github/workflows/build_pakcage_x86_64.yml", "keys", "luci", "packages",
    )
    selected = set()
    for path in filter(None, changes.split("\0")):
        owner = "/".join(path.split("/")[:3])
        if owner not in known:
            return None
        selected.add(owner)

    retained = [apk for apk, owner in published.items() if owner not in selected]
    if not published or any(not apk.is_file() for apk in retained):
        return None
    return selected, retained


def main() -> None:
    subprocess.run(["git", "config", "--global", "--add", "safe.directory", SOURCE], check=True)
    feeds = Path("feeds.conf.default").read_text()
    Path("feeds.conf").write_text(f"{feeds.rstrip()}\nsrc-link packages_ci {SOURCE}\n")
    subprocess.run(["./scripts/feeds", "update", "-a"], check=True)
    subprocess.run(["./scripts/feeds", "install", "-p", "packages_ci", "-f", "-a"], check=True)

    inputs = build_inputs()
    packages = source_packages()
    previous = published_packages(inputs, set(packages))
    if previous is None:
        print("Building the complete feed", flush=True)
        selected, retained = set(packages), []
        targets = ["package/compile"]
    else:
        changed, retained = previous
        selected = changed & packages.keys()
        ordered = sorted(selected)
        targets = [f"package/feeds/packages_ci/{Path(src).name}/compile" for src in ordered]
        print(f"Building {', '.join(ordered) or 'no changed packages'}, retaining {len(retained)} APKs", flush=True)

    expected = {name for src in selected for name in packages[src]}
    Path(".config").write_text(
        "# CONFIG_ALL is not set\n# CONFIG_ALL_NONSHARED is not set\n# CONFIG_ALL_KMODS is not set\n"
        + "".join(f"CONFIG_PACKAGE_{name}=m\n" for name in sorted(expected))
    )
    key = os.environ.pop("PRIVATE_KEY")
    with os.fdopen(os.open("private-key.pem", os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "w") as file:
        file.write(key + "\n")

    subprocess.run(["make", "defconfig"], check=True)
    if targets:
        subprocess.run([
            "make", "-j", output("nproc"), "BUILD_LOG=1", f"BUILD_LOG_DIR={ARTIFACTS / 'logs'}",
            "CONFIG_AUTOREMOVE=y", "CONFIG_SIGNED_PACKAGES=y", *targets,
        ], check=True)

    OUTPUT.mkdir(parents=True, exist_ok=True)
    built = set()
    for apk in OUTPUT.glob("*.apk"):
        info = json.loads(output(APK, "adbdump", "--format", "json", str(apk)))["info"]
        owner = Path(info["origin"]).relative_to(SOURCE).as_posix()
        if owner in selected:
            built.add(info["name"])
        else:
            apk.unlink()
    if built != expected:
        raise SystemExit(f"Built APKs differ from selected packages: {', '.join(sorted(built ^ expected))}")
    for apk in retained:
        shutil.copy2(apk, OUTPUT / apk.name)

    subprocess.run([
        "make", "CONFIG_SIGNED_PACKAGES=y", f"PACKAGE_SUBDIRS={OUTPUT.resolve()}", "package/index",
    ], check=True)
    (OUTPUT / "build-inputs").write_text(inputs)
    shutil.copytree(OUTPUT, ARTIFACTS / OUTPUT)


if __name__ == "__main__":
    main()
