/* Web interface of the Nuki plugin (bridges, devices, MQTT).
   The markup is in templates/settings.html, the texts come from there in NUKI.text. */
$(function () {
	'use strict';

	const T = NUKI.text;
	const byId = id => document.getElementById(id);
	const main = byId('nk-main'), pinForm = byId('nk-pin'), dialog = byId('nk-dialog');
	const lang = document.documentElement.lang || undefined;
	let pin = sessionStorage.getItem('securePIN');

	class PinError extends Error {}

	/* ---- Helpers ---- */

	const fromTemplate = id => byId(id).content.cloneNode(true);

	function note(target, text, kind) {
		target.textContent = text || '';
		target.className = 'nk-note' + (kind ? ' nk-' + kind : '');
	}

	function fact(list, label, value, kind) {
		if (value === undefined || value === null || value === '') return;
		const dt = document.createElement('dt'), dd = document.createElement('dd');
		dt.textContent = label;
		dd.textContent = value;
		if (kind) dd.className = 'nk-' + kind;
		list.append(dt, dd);
	}

	function dateTime(value) {
		const d = new Date(value);
		return isNaN(d) ? '' : d.toLocaleString(lang, { dateStyle: 'medium', timeStyle: 'short' });
	}

	async function call(action, params, timeout) {
		let data;
		try {
			data = await $.ajax({
				type: 'POST', dataType: 'json', timeout: timeout || 60000,
				data: Object.assign({ ajax: action, secpin: pin }, params)
			});
		} catch (xhr) {
			throw new Error(T.failed + ': ' + (xhr.status || '') + ' ' + xhr.statusText);
		}
		if (data.secpinerror) {
			askPin(data.error == 3 ? T.pinLocked : T.pinWrong);
			throw new PinError();
		}
		return data;
	}

	/* Runs a task and shows what went wrong. A wrong PIN has its own form. */
	async function run(target, task) {
		try {
			await task();
		} catch (e) {
			if (!(e instanceof PinError)) note(target, e.message, 'bad');
		}
	}

	/* Marks wrong fields and returns true if all are right. */
	const CHECKS = {
		host: v => /^[a-z0-9]([a-z0-9.:-]*[a-z0-9])?$/i.test(v),
		port: v => /^\d{1,5}$/.test(v) && v >= 1 && v <= 65535,
		token: v => /^[a-z0-9]*$/i.test(v),
		topic: v => /^(?!.*\/\/)[^+#]+$/.test(v)
	};
	function valid(form) {
		let first = null;
		form.querySelectorAll('[data-check]').forEach(input => {
			input.value = input.value.trim();
			const field = input.closest('.nk-field'), ok = input.matches(':disabled') || CHECKS[input.dataset.check](input.value);
			let hint = field.querySelector('.nk-wrong');
			if (hint) hint.remove();
			ok ? input.removeAttribute('aria-invalid') : input.setAttribute('aria-invalid', 'true');
			if (ok) return;
			hint = document.createElement('span');
			hint.className = 'nk-wrong';
			hint.textContent = input.dataset.error;
			input.after(hint);
			first = first || input;
		});
		if (first) first.focus();
		return !first;
	}

	/* Opens the dialog with a template and returns its body. The body is new
	   each time, so a late answer cannot write into the next dialog. */
	function open(title, template) {
		const body = document.createElement('div');
		body.className = 'nk-body';
		body.append(fromTemplate(template));
		byId('nk-title').textContent = title;
		dialog.querySelector('.nk-body').replaceWith(body);
		if (!dialog.open) dialog.showModal();
		return body;
	}
	const isShown = body => dialog.open && body.isConnected;

	byId('nk-close').addEventListener('click', () => dialog.close());
	dialog.addEventListener('click', e => { if (e.target === dialog) dialog.close(); });

	/* ---- SecurePIN ---- */

	function askPin(message) {
		pin = null;
		sessionStorage.removeItem('securePIN');
		if (dialog.open) dialog.close();
		main.hidden = true;
		pinForm.hidden = false;
		note(pinForm.querySelector('.nk-note'), message, 'bad');
		byId('nk-pin-input').focus();
	}

	pinForm.addEventListener('submit', async e => {
		e.preventDefault();
		const input = byId('nk-pin-input'), button = pinForm.querySelector('button'), hint = pinForm.querySelector('.nk-note');
		button.disabled = true;
		note(hint, T.wait);
		try {
			const data = await $.ajax({ type: 'POST', dataType: 'json', data: { ajax: 'checksecpin', secpin: input.value } });
			if (data.error && data.error != 0) {
				note(hint, T.pinWrong, 'bad');
				input.select();
			} else {
				pin = input.value;
				sessionStorage.setItem('securePIN', pin);
				input.value = '';
				note(hint, '');
				start();
			}
		} catch (xhr) {
			note(hint, T.pinFailed, 'bad');
		}
		button.disabled = false;
	});

	/* ---- Bridges ---- */

	let bridges = {};
	const bridgeName = b => 'Bridge ' + (b.bridgeId || b.intBridgeId);

	async function loadBridges() {
		const data = await call('getconfig', { config: 'bridges' });
		bridges = data.error ? {} : data;
		const list = byId('nk-list'), ids = Object.keys(bridges);
		list.replaceChildren();
		byId('nk-empty').hidden = ids.length > 0;
		ids.forEach(id => {
			const card = fromTemplate('nk-tpl-bridge').firstElementChild, b = bridges[id];
			card.querySelector('h2').textContent = bridgeName(b);
			card.querySelector('.nk-address').textContent = b.ip + ':' + b.port;
			card.querySelector('.nk-state').textContent = T.wait;
			card.addEventListener('click', e => {
				const button = e.target.closest('[data-do]');
				if (button) bridgeActions[button.dataset.do](id);
			});
			list.append(card);
			checkBridge(id, card);
		});
	}

	async function checkBridge(id, card) {
		const state = card.querySelector('.nk-state');
		try {
			const data = await call('checktoken', { bridgeid: id }), token = bridges[id] && bridges[id].token;
			const works = data.online && data.auth;
			state.textContent = !data.online ? T.offline : works ? T.online : token ? T.tokenInvalid : T.tokenMissing;
			state.className = 'nk-state ' + (works ? 'nk-good' : 'nk-bad');
			card.querySelector('[data-do=activate]').classList.toggle('nk-main', !!data.online && !data.auth);
		} catch (e) {
			if (!(e instanceof PinError)) {
				state.textContent = T.noData;
				state.className = 'nk-state nk-bad';
			}
		}
	}

	/* The same form adds a new bridge (no id) and edits a known one. */
	function bridgeForm(id) {
		const body = open(id ? T.editTitle.trim() + ' ' + id : T.addTitle, 'nk-tpl-form');
		const form = body.querySelector('form'), hint = body.querySelector('.nk-note');
		if (id) {
			form.bridgeip.value = bridges[id].ip || '';
			form.bridgeport.value = bridges[id].port || '';
			form.bridgetoken.value = bridges[id].token || '';
		} else {
			form.bridgeport.value = 8080;
		}
		form.bridgeip.focus();
		form.addEventListener('submit', e => {
			e.preventDefault();
			if (!valid(form)) return;
			const button = form.querySelector('[type=submit]');
			button.disabled = true;
			note(hint, T.saving);
			run(hint, async () => {
				const data = await call(id ? 'editbridge' : 'addbridge', {
					bridgeid: id, bridgeip: form.bridgeip.value, bridgeport: form.bridgeport.value, bridgetoken: form.bridgetoken.value
				});
				await loadBridges();
				// Without a token the callback cannot be set yet, that is no error here
				if (data.error && form.bridgetoken.value) throw new Error(data.message);
				if (isShown(body)) dialog.close();
				note(byId('nk-note'), T.saved, 'good');
			}).then(() => { button.disabled = false; });
		});
	}

	const bridgeActions = {
		edit: bridgeForm,

		activate(id) {
			const body = open(T.activateTitle + ' ' + id, 'nk-tpl-activate');
			const hint = body.querySelector('.nk-note'), again = body.querySelector('[data-do=again]'), box = body.firstElementChild;
			again.addEventListener('click', () => bridgeActions.activate(id));
			box.classList.add('nk-running');
			note(hint, T.activateWait);
			run(hint, async () => {
				const data = await call('activatebridge', { bridgeid: id }, 90000);
				if (data.error || !data.auth) throw new Error(T.activateFailed + ' (' + data.message + ')');
				if (isShown(body)) dialog.close();
				note(byId('nk-note'), T.activateOk, 'good');
				await loadBridges();
			}).then(() => {
				box.classList.remove('nk-running');
				again.hidden = false;
			});
		},

		remove(id) {
			const body = open(T.removeTitle + ' ' + id + '?', 'nk-tpl-remove');
			body.querySelector('[data-do=no]').addEventListener('click', () => dialog.close());
			body.querySelector('[data-do=yes]').addEventListener('click', () => run(body.querySelector('.nk-note'), async () => {
				const data = await call('deletebridge', { bridgeid: id });
				if (data.error && data.error != 0) throw new Error(T.failed);
				dialog.close();
				await loadBridges();
			}));
		},

		details(id) {
			const body = open(T.detailsTitle.trim() + ' ' + id, 'nk-tpl-details');
			const hint = body.querySelector('.nk-note'), facts = body.querySelector('.nk-facts'), callbacks = body.querySelector('.nk-callbacks');
			note(hint, T.wait);

			run(hint, async () => {
				const data = await call('checktoken', { bridgeid: id });
				if (!data.online) throw new Error(T.offline);
				if (!data.auth) throw new Error(T.tokenFailed);
				const ids = data.ids || {}, versions = data.versions || {}, b = bridges[id];
				note(hint, '');
				fact(facts, T.address, b.ip + ':' + b.port);
				fact(facts, T.type, NUKI.bridgeType[data.bridgeType] || data.bridgeType);
				fact(facts, T.internalId, b.intBridgeId);
				fact(facts, T.hardwareId, ids.hardwareId);
				fact(facts, T.serverId, ids.serverId);
				fact(facts, T.firmware, versions.firmwareVersion);
				fact(facts, T.wifiFirmware, versions.wifiFirmwareVersion);
				fact(facts, T.appVersion, versions.appVersion);
				fact(facts, T.uptime, duration(data.uptime));
				fact(facts, T.time, dateTime(data.currentTime));
				fact(facts, T.serverConnected, data.serverConnected ? T.yes : T.no);
			});

			run(hint, async () => {
				const data = await call('ajax_callback_list', { bridgeid: id });
				if (!data.callbacks) return;
				callbacks.querySelector('ul').replaceChildren(...data.callbacks.map(c => {
					const li = document.createElement('li');
					li.textContent = c.url;
					return li;
				}));
				callbacks.hidden = false;
			});

			callbacks.querySelector('[data-do=reset]').addEventListener('click', e => {
				e.target.disabled = true;
				run(hint, async () => {
					const data = await call('bridge_reset_callbacks', { bridgeid: id });
					if (data.error && data.error != 0) throw new Error(data.message);
					if (isShown(body)) bridgeActions.details(id);
				}).then(() => { e.target.disabled = false; });
			});
		}
	};

	function duration(seconds) {
		if (!(seconds >= 0)) return '';
		const d = Math.floor(seconds / 86400), h = Math.floor(seconds % 86400 / 3600), m = Math.floor(seconds % 3600 / 60);
		return (d ? d + ' d ' : '') + (d || h ? h + ' h ' : '') + m + ' min';
	}

	/* ---- Devices ---- */

	const LOOK = {
		lock: { 1: 'locked', 2: 'busy', 3: 'open', 4: 'busy', 5: 'open', 6: 'open', 7: 'busy', 254: 'blocked' },
		opener: { 1: 'locked', 3: 'open', 5: 'open', 7: 'busy' }
	};

	async function loadDevices() {
		const data = await call('getconfig', { config: 'devices' });
		const devices = data.error ? [] : Object.values(data);
		devices.sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''), lang));
		byId('nk-list').replaceChildren(...devices.map(deviceCard));
		byId('nk-empty').hidden = devices.length > 0;
	}

	function deviceCard(d) {
		const card = fromTemplate('nk-tpl-device').firstElementChild, facts = card.querySelector('.nk-facts');
		const kind = d.deviceType == 2 ? 'opener' : 'lock', s = d.lastKnownState || {}, always = kind === 'opener' && s.mode == 3;
		card.classList.add('nk-is-' + kind, 'nk-is-' + (always ? 'open' : LOOK[kind][s.state] || 'unknown'));
		card.querySelector('h2').textContent = d.name || d.BLEName || d.nukiId;
		card.querySelector('.nk-type').textContent = NUKI.deviceType[d.deviceType] || 'Nuki';
		card.querySelector('.nk-status').textContent = always ? T.continuous : T[kind][s.state] || T.noState;
		card.querySelector('.nk-door').textContent = { 2: T.doorClosed, 3: T.doorOpened }[s.doorsensorState] || '';

		if (s.batteryCritical !== undefined) {
			const charge = s.batteryChargeState > 0 ? s.batteryChargeState + ' %' : '';
			fact(facts, T.battery, s.batteryCritical ? [T.batteryLow, charge].filter(Boolean).join(', ') : charge || T.batteryOk, s.batteryCritical ? 'bad' : '');
		}
		if (d.rssi) fact(facts, T.signal, d.rssi + ' dBm', d.rssi < -80 ? 'bad' : '');
		if (!d.paired) fact(facts, T.paired, T.no, 'bad');
		fact(facts, T.reported, s.timestamp ? dateTime(s.timestamp) : '');
		fact(facts, T.nukiId, d.nukiId);
		fact(facts, T.bridgeId, d.bridgeId);
		card.querySelector('[data-do=loxone]').addEventListener('click', () => loxone(d));
		return card;
	}

	function loxone(d) {
		const body = open(T.loxoneTitle.trim() + ' ' + d.name, 'nk-tpl-loxone'), hint = body.querySelector('.nk-note');
		note(hint, T.wait);
		run(hint, async () => {
			const data = await call('getdevicedownloads', { bridgeId: d.bridgeId, nukiId: d.nukiId }), p = data.payload;
			if (!p) throw new Error(data.message || T.noData);
			note(hint, '');
			body.querySelectorAll('[data-file]').forEach(a => {
				a.href = URL.createObjectURL(new Blob([p[a.dataset.file]], { type: 'application/xml' }));
				a.download = p[a.dataset.file + 'Filename'];
			});
			body.querySelector('.nk-table').innerHTML = p.mqttTable;
			// One value per line instead of "0..Battery ok 1..Battery low" in a row
			body.querySelectorAll('.mqtttable td:last-child').forEach(td => {
				td.textContent = td.textContent.trim().replace(/\s+(?=-?\d+\.\.)/g, '\n');
			});
			body.querySelector('.nk-loxone').hidden = false;
		});
	}

	/* ---- MQTT ---- */

	const mqtt = byId('nk-mqtt');

	function mqttOwnBroker() {
		byId('nk-broker').disabled = !!(mqtt.usemqttgateway && mqtt.usemqttgateway.checked);
	}

	async function loadMqtt() {
		const data = await call('getconfig', { config: 'mqtt' });
		mqtt.topic.value = data.topic || 'nuki';
		['server', 'port', 'username', 'password'].forEach(name => { mqtt[name].value = data[name] || ''; });
		if (mqtt.usemqttgateway) mqtt.usemqttgateway.checked = data.usemqttgateway === 'true';
		mqttOwnBroker();
	}

	if (mqtt) {
		const hint = mqtt.querySelector('.nk-row .nk-note');
		mqtt.addEventListener('change', mqttOwnBroker);
		mqtt.addEventListener('input', () => note(hint, ''));
		mqtt.addEventListener('submit', e => {
			e.preventDefault();
			if (!valid(mqtt)) return;
			note(hint, T.saving);
			run(hint, async () => {
				const data = await call('savemqtt', {
					topic: mqtt.topic.value, usemqttgateway: !!(mqtt.usemqttgateway && mqtt.usemqttgateway.checked),
					server: mqtt.server.value, port: mqtt.port.value, username: mqtt.username.value, password: mqtt.password.value
				});
				if (data.error && data.error != 0) throw new Error(T.failed);
				note(hint, T.saved, 'good');
			});
		});
	}

	/* ---- Start ---- */

	const load = { bridges: loadBridges, devices: loadDevices, mqtt: loadMqtt }[NUKI.form];

	function search() {
		const button = byId('nk-search'), hint = byId('nk-note');
		button.disabled = true;
		note(hint, T.searching);
		return run(hint, async () => {
			const data = await call(NUKI.form === 'bridges' ? 'searchbridges' : 'searchdevices');
			if (data.error && data.error != 0) throw new Error(T.failed);
			await load();
			note(hint, '');
		}).then(() => { button.disabled = false; });
	}

	async function start() {
		pinForm.hidden = true;
		main.hidden = false;
		const hint = byId('nk-note') || document.querySelector('#nk-main .nk-note');
		await run(hint, load);
		// The devices are asked for their state each time the page is opened
		if (NUKI.form === 'devices' && pin !== null) search();
	}

	if (byId('nk-search')) byId('nk-search').addEventListener('click', search);
	if (byId('nk-add')) byId('nk-add').addEventListener('click', () => bridgeForm());

	if (pin === null) {
		pinForm.hidden = false;
		byId('nk-pin-input').focus();
	} else {
		start();
	}
});
