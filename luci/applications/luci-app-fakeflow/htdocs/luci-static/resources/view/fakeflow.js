'use strict';
'require view';
'require form';
'require uci';
'require rpc';
'require poll';
'require fs';
'require tools.widgets as widgets';

var callServiceList = rpc.declare({
	object: 'service',
	method: 'list',
	params: [ 'name' ],
	reject: true
});

async function getServiceStatus(config) {
	var res = await L.resolveDefault(callServiceList(config), null);
	if (!L.isObject(res))
		return null;

	return Object.values(res[config]?.instances || {}).some(i => i?.running === true);
}

function renderStatus(name, running, initial) {
	if (running == null)
		return E('em', {}, initial ? _('Collecting data...') : name + ' ' + _('Status query failed'));

	return E('em', {}, [
		E('b', {}, [
			E('span', { style: 'color: ' + (running ? 'green' : 'red') },
				name + ' ' + (running ? _('RUNNING') : _('NOT RUNNING')))
		])
	]);
}

function updateStatus(node, name, running) {
	if (!node)
		return;

	while (node.firstChild)
		node.removeChild(node.firstChild);

	node.appendChild(renderStatus(name, running));
}

function normalizePayloadSelection(value, payloadDir) {
	var items = Array.isArray(value) ? value : (value ? [ value ] : []);
	var names = new Set();

	for (var item of items) {
		if (item === payloadDir)
			continue;

		if (item.startsWith(payloadDir + '/'))
			item = item.slice(payloadDir.length + 1);
		else if (item.startsWith('/'))
			item = item.slice(1);

		item = item.replace(/^(?:\.\/)+/, '');
		if (item.split('/').every(part => part && part !== '.' && part !== '..'))
			names.add(item);
	}

	return Array.from(names);
}

return view.extend({
	load: function() {
		this.config = L.env.requestpath.slice(-1)[0] === 'fakesip' ? 'fakesip' : 'fakehttp';
		this.payloadDir = '/etc/' + this.config + '/payloads';
		return Promise.all([
			uci.load(this.config),
			getServiceStatus(this.config)
		]);
	},

	handleSave: async function() {
		if (this.payload.isActive('main'))
			await this.refreshFiles();

		for (var file of this.payload.formvalue('main')) {
			if (!this.declared.has(file)) {
				this.declared.add(file);
				this.payload.value(file);
			}
		}

		await this.map.save();
		await this.refreshFiles();
	},

	render: async function(data) {
		var config = this.config;
		var http = config === 'fakehttp';
		var name = http ? 'FakeHTTP' : 'FakeSIP';
		var defaultMode = http ? 'host' : 'uri';
		var payloadDir = this.payloadDir;
		var files = [], listError;
		var wiki = 'https://github.com/MikeWang000000/' + name + '/wiki';
		var description = http ?
			_('FakeHTTP disguises TCP connections as HTTP or HTTPS traffic using Netfilter Queue (NFQUEUE).') :
			_('FakeSIP disguises UDP traffic as SIP using Netfilter Queue (NFQUEUE).');
		var m = this.map = new form.Map(config, name, description + '<br />' +
			_('Usage') + ': <a href="' + wiki + '" target="_blank" rel="noopener">' + wiki + '</a>');

		var statusNode = null;
		var running = data[1];
		var statusSection = m.section(form.TypedSection, config);
		statusSection.anonymous = true;
		statusSection.addremove = false;
		statusSection.template = 'cbi/nullsection';

		var status = statusSection.option(form.DummyValue, '_status');
		status.render = function() {
			statusNode = E('p', { style: 'margin: 10px; font-size: 16px;' }, renderStatus(name, running, !statusNode));
			return E('fieldset', { 'class': 'cbi-section' }, statusNode);
		};

		var s = m.section(form.NamedSection, 'main', config);
		s.tab('basic', _('General Settings'));
		s.tab('advanced', _('Advanced settings'));

		var oEnabled = s.taboption('basic', form.Flag, 'enabled', _('Enable service'));
		oEnabled.default = '0';
		oEnabled.rmempty = false;

		var oMode = s.taboption('basic', form.ListValue, 'mode', _('Operating mode'),
			_('Switching modes preserves the settings of the other mode.'));
		oMode.value(defaultMode, http ? _('Hostname mode (-h / -e)') : _('URI mode (-u)'));
		oMode.value('payload', _('Binary payload mode (-b)'));
		oMode.default = uci.get(config, 'main', 'payload_file')?.length
			? 'payload' : defaultMode;
		oMode.rmempty = false;

		var oHost = s.taboption('basic', form.DynamicList, 'host',
			http ? _('HTTP hostnames (-h)') : _('SIP URIs (-u)'),
			http ? _('Enter at least one HTTP or HTTPS hostname in hostname mode.') : _('In URI mode, each entry adds a separate -u argument.'));
		oHost.rmempty = true;
		oHost.retain = true;
		oHost.depends('mode', defaultMode);

		if (http) {
			var oHttpsHost = s.taboption('basic', form.DynamicList, 'httpshost', _('HTTPS hostnames (-e)'),
				_('Enter at least one HTTP or HTTPS hostname in hostname mode.'));
			oHttpsHost.rmempty = true;
			oHttpsHost.retain = true;
			oHttpsHost.depends('mode', 'host');
			oHost.validate = oHttpsHost.validate = function(sectionId) {
				if (oMode.formvalue(sectionId) !== 'host' ||
				    oHost.formvalue(sectionId)?.length || oHttpsHost.formvalue(sectionId)?.length)
					return true;

				return _('Hostname mode requires at least one -h or -e entry.');
			};
		}

		var oPayloadManager = s.taboption('basic', form.FileUpload, '_payload_manager', _('Manage payload files'),
			_('Upload, download or delete files in %s.').format(payloadDir));
		oPayloadManager.root_directory = payloadDir;
		oPayloadManager.browser = true;
		oPayloadManager.enable_download = true;
		oPayloadManager.depends('mode', 'payload');
		oPayloadManager.write = function() {};
		oPayloadManager.remove = function() {};

		var oPayloadFiles = this.payload = s.taboption('basic', form.MultiValue, 'payload_file', _('Active payload files (-b)'),
			_('Select one or more files. Each selected file adds a separate -b argument.'));
		oPayloadFiles.rmempty = true;
		oPayloadFiles.retain = true;
		oPayloadFiles.create = false;
		oPayloadFiles.display_size = 8;
		oPayloadFiles.dropdown_size = 12;
		oPayloadFiles.depends('mode', 'payload');
		oPayloadFiles.cfgvalue = function(sectionId) {
			return normalizePayloadSelection(uci.get(config, sectionId, 'payload_file'), payloadDir);
		};
		oPayloadFiles.validate = function(sectionId) {
			if (listError)
				return listError;

			var value = this.formvalue(sectionId) || [];

			if (value.length > 0) {
				// Only the root is listed. Keep configured subpaths without discovering new ones.
				var configured = this.cfgvalue(sectionId);
				return value.every(file => files.includes(file) || (file.includes('/') && configured.includes(file))) ||
					_('A selected payload file is missing. Refresh the list and select again.');
			}

			if (files.length === 1)
				return true;

			if (files.length === 0)
				return _('Upload at least one payload file first.');

			return _('Select at least one file in binary payload mode.');
		};

		// Map.save() renders a fresh MultiValue from its declared choices.
		var declared = this.declared = new Set(oPayloadFiles.cfgvalue('main'));
		for (var file of declared)
			oPayloadFiles.value(file);
		if (!declared.size)
			oPayloadFiles.value('', _('No payload files are available in this directory.'));

		var previous;
		this.refreshFiles = async function() {
			var entries;
			try {
				entries = await fs.list(payloadDir);
				listError = null;
			}
			catch (err) {
				listError = err.message || String(err);
			}

			var dropdown = oPayloadFiles.getUIElement('main');
			if (entries) {
				var names = entries.filter(e => e.type === 'file').map(e => e.name).sort(L.naturalCompare);
				if (previous !== dropdown || JSON.stringify(names) !== JSON.stringify(files)) {
					files = names;
					previous = dropdown;
					// Keep missing selections visible until explicitly deselected.
					dropdown.clearChoices();
					dropdown.addChoices(files, Object.fromEntries(files.map(name => [name, [name]])));
				}
			}

			dropdown.triggerValidation();
		};

		var i = s.taboption('basic', widgets.DeviceSelect, 'iface', _('Network interfaces (-i)'),
			_('Each selected interface adds a separate -i argument.'));
		i.multiple = true;
		i.rmempty = false;
		i.nocreate = false;

		function integer(option, title, description) {
			var field = s.taboption('advanced', form.Value, option, title, description);
			field.datatype = 'uinteger';
			field.rmempty = true;
		}

		integer('fwmark', _('Queue bypass fwmark (-m)'));
		integer('num', _('Netfilter queue number (-n)'));
		integer('repeat', _('Packet repetitions (-r)'));
		integer('ttl', _('Generated packet TTL (-t)'), _('The default is 3.'));
		integer('mask', _('fwmark mask (-x)'));
		integer('pct', _('Raise TTL dynamically to a percentage of the estimated hop count (-y)'));

		var node = await m.render();
		await this.refreshFiles();
		// Map.save() replaces statusNode. Register the poll only once per view.
		poll.add(async () => {
			running = await getServiceStatus(config);
			updateStatus(statusNode, name, running);
		}, 3);

		poll.add(async () => {
			if (oPayloadFiles.isActive('main'))
				await this.refreshFiles();
		});
		return node;
	}
});
