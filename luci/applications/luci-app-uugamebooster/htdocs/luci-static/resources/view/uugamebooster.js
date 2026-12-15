'use strict';
'require view';
'require form';
'require uci';
'require rpc';
'require poll';
'require fs';
'require ui';

var HELPER = '/usr/bin/uugamebooster-update';
var DOWNLOAD_URL = 'https://adl.netease.com/d/g/uu/c/uu_router?from=qr';
var GUIDE_STYLE = [
	'.uu-guide { margin: 0 0 1rem; padding: 0; color: inherit; background: var(--background-color-high, var(--s1, transparent)); border: 1px solid var(--border-color-medium, var(--line, rgba(128, 128, 128, .35))); border-radius: var(--r-lg, 4px); box-shadow: var(--v-shadow, none); }',
	'.uu-guide > summary { cursor: pointer; padding: .75rem 1.25rem; font-weight: 600; color: inherit; }',
	'.uu-guide[open] > summary { border-bottom: 1px solid var(--border-color-medium, var(--line, rgba(128, 128, 128, .35))); }',
	'.uu-guide-body { display: flex; flex-wrap: wrap; align-items: flex-start; gap: 1.25rem; padding: 1rem 1.25rem; }',
	'.uu-guide-qr { display: flex; flex: 0 0 auto; flex-direction: column; align-items: center; gap: .5rem; max-width: 100%; }',
	'.uu-guide-qr-image { display: block; width: 128px; height: 128px; max-width: none; background: #fff; }',
	'.uu-guide-download { font-size: .75rem; line-height: 1.4; text-align: center; }',
	'.uu-guide-steps { flex: 1 1 16rem; min-width: 0; margin: 0; padding-left: 1.5rem; list-style: decimal outside; }',
	'.uu-guide-steps > li { margin: 0 0 .5rem; padding-left: .25rem; color: inherit; line-height: 1.5; }',
	'.uu-guide-steps > li:last-child { margin-bottom: 0; }',
	'@media (max-width: 600px) { .uu-guide-body { flex-direction: column; } .uu-guide-qr { align-self: center; } .uu-guide-steps { flex: 0 0 auto; width: 100%; } }'
].join('\n');

var callServiceList = rpc.declare({
	object: 'service',
	method: 'list',
	params: [ 'name' ],
	expect: { '': {} }
});

function isServiceRunning(res) {
	var service = res && res.uugamebooster;
	var instances = service && service.instances;
	var instanceNames = instances ? Object.keys(instances) : [];

	for (var i = 0; i < instanceNames.length; i++) {
		var instance = instances[instanceNames[i]];

		if (!instance || instance.running !== false)
			return true;
	}

	return false;
}

function renderStatus(running) {
	if (running == null)
		return _('Collecting data...');

	return E('span', { style: 'color:' + (running ? 'green' : 'red') + ';font-weight:bold' },
		_('UU Game Booster') + ' - ' + (running ? _('RUNNING') : _('NOT RUNNING')));
}

function commandOutput(res) {
	return [ res && res.stdout, res && res.stderr ].filter(function(value) {
		return value != null && String(value).trim().length > 0;
	}).join('\n');
}

function versionText(res) {
	var match = commandOutput(res).match(/^version:\s*(\S+)/m);

	return match ? match[1] : _('Unknown');
}

function outputText(res) {
	return commandOutput(res).trim() || _('Unknown');
}

function updateStatus(node, running) {
	if (!node)
		return;

	var status = renderStatus(running);
	while (node.firstChild)
		node.removeChild(node.firstChild);

	if (typeof status === 'string')
		node.appendChild(document.createTextNode(status));
	else
		node.appendChild(status);
}

function updateAvailable(currentVersion, latestVersion) {
	return currentVersion !== _('Unknown') && latestVersion !== _('Unknown') && currentVersion !== latestVersion;
}

return view.extend({
	load: function() {
		return Promise.all([
			uci.load('uugamebooster'),
			L.resolveDefault(callServiceList('uugamebooster'), null),
			L.resolveDefault(fs.exec('/usr/bin/uugamebooster', [ '-v' ]), null),
			L.resolveDefault(fs.exec(HELPER, [ 'latest' ]), null)
		]);
	},

	render: function(data) {
		var m = new form.Map('uugamebooster', _('UU Game Accelerator'), _('Provides network acceleration services for game consoles; paid service required.'));
		var statusNode = null;
		var initialStatus = data[1] ? isServiceRunning(data[1]) : null;
		var currentVersion = data[2] ? versionText(data[2]) : _('Unknown');
		var latestVersion = data[3] ? outputText(data[3]) : _('Unknown');

		var statusSection = m.section(form.NamedSection, '_status');
		statusSection.anonymous = true;
		statusSection.render = function() {
			statusNode = E('div', { id: 'service_status' }, renderStatus(initialStatus));

			poll.add(function() {
				return L.resolveDefault(callServiceList('uugamebooster'), null).then(function(res) {
					updateStatus(statusNode, res ? isServiceRunning(res) : null);
				});
			}, 3);

			return E('div', { 'class': 'cbi-section' }, statusNode);
		};

		var s = m.section(form.NamedSection, 'config', 'uugamebooster');
		s.anonymous = true;
		s.addremove = false;

		var enabled = s.option(form.Flag, 'enabled', _('Enable'));
		enabled.default = '0';
		enabled.rmempty = false;

		var version = s.option(form.DummyValue, '_version', _('Current Version'));
		version.cfgvalue = function() {
			return currentVersion;
		};

		var latest = s.option(form.DummyValue, '_latest_version', _('Latest Version'));
		latest.cfgvalue = function() {
			return latestVersion;
		};

		if (updateAvailable(currentVersion, latestVersion)) {
			var update = s.option(form.DummyValue, '_online_update', _('Online Update'));
			update.render = function() {
				return E('div', { 'class': 'cbi-value', style: 'margin: 12px 0 10px 0;' }, [
					E('label', { 'class': 'cbi-value-title' }, _('Online Update')),
					E('div', { 'class': 'cbi-value-field' }, [
						E('button', {
							'class': 'btn cbi-button cbi-button-apply',
							type: 'button',
							click: function(ev) {
								return update.onclick('config', ev);
							}
						}, _('Update Now'))
					])
				]);
			};
			update.onclick = function(sectionId, ev) {
				var button = ev && ev.currentTarget;
				var logNode = E('pre', { style: 'white-space: pre-wrap; max-height: 24em; overflow: auto;' }, _('Starting update...'));
				var timer = null;

				function setButton(disabled) {
					if (!button)
						return;

					button.disabled = disabled;
					button.textContent = disabled ? _('Updating...') : _('Update Now');
				}

				function refreshLog() {
					return Promise.all([
						L.resolveDefault(fs.exec(HELPER, [ 'log' ]), null),
						L.resolveDefault(fs.exec(HELPER, [ 'status' ]), null)
					]).then(function(data) {
						var output = outputText(data[0]);
						var status = outputText(data[1]);

						logNode.textContent = output;
						logNode.scrollTop = logNode.scrollHeight;

						if (status === 'running') {
							timer = window.setTimeout(refreshLog, 1000);
							return;
						}

						setButton(false);

						if (status === 'completed')
							window.setTimeout(function() { window.location.reload(); }, 1200);
					});
				}

				setButton(true);
				ui.showModal(_('Online Update'), [
					logNode,
					E('div', { 'class': 'right' }, [
						E('button', {
							'class': 'btn cbi-button cbi-button-neutral',
							click: function() {
								if (timer)
									window.clearTimeout(timer);
								ui.hideModal();
							}
						}, _('Close'))
					])
				]);

				return fs.exec(HELPER, [ 'start' ]).then(function() {
					return refreshLog();
				}).catch(function(err) {
					setButton(false);
					logNode.textContent = err.message || String(err);
				});
			};
			update.write = function() {};
			update.remove = function() {};
		}

		var guideSection = m.section(form.TypedSection, 'uugamebooster');
		guideSection.anonymous = true;
		guideSection.addremove = false;
		guideSection.template = 'cbi/nullsection';

		var guide = guideSection.option(form.DummyValue, '_guide');
		guide.render = function() {
			return E('div', {}, [
				E('style', {}, GUIDE_STYLE),
				E('details', { 'class': 'uu-guide' }, [
					E('summary', {}, _('User Guide')),
					E('div', { 'class': 'uu-guide-body' }, [
						E('div', { 'class': 'uu-guide-qr' }, [
							E('a', {
								href: DOWNLOAD_URL,
								target: '_blank',
								rel: 'noopener noreferrer'
							}, [
								E('img', {
									'class': 'uu-guide-qr-image',
									src: '/uugamebooster/uu_router_qr.png',
									width: '128',
									height: '128',
									alt: _('QR code for the UU Console Accelerator App download')
								})
							]),
							E('a', {
								'class': 'uu-guide-download',
								href: DOWNLOAD_URL,
								target: '_blank',
								rel: 'noopener noreferrer'
							}, _('Download App'))
						]),
						E('ol', { 'class': 'uu-guide-steps' }, [
							E('li', {}, _('Download the UU Console Accelerator App')),
							E('li', {}, _("Connect your phone to the router's Wi-Fi, then add the device in the App and bind the router")),
							E('li', {}, _('Select the game console to enable acceleration'))
						])
					])
				])
			]);
		};
		guide.write = function() {};
		guide.remove = function() {};

		return m.render();
	}
});
