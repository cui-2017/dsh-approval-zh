import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import vm from 'node:vm';
import {displayParts, formatDisplay} from '../src/zh-display.mjs';

// All requests and paths are synthetic. The VM supplies only an in-memory client context.
const readBundleFile = path => readFileSync(new URL(path, import.meta.url), 'utf8');
const source = readBundleFile('../client.js');
const manifest = JSON.parse(readBundleFile('../package.json'));
const patch = readBundleFile('../cordis.patch.yml');
const auto = 'Auto review denied tool "pwsh"';
const full = 'escalate sandbox to danger-full-access: ';
const workspace = 'escalate sandbox to workspace-write: ';
const directory = 'C:\\示例\\目录 A';
const remote = `escalate sandbox to workspace-write on example-host in ${directory}: Please allow access.`;
const pluginTail = '. Profile changes persist across sessions; installed Host code runs outside the workspace sandbox.';
const pluginReason = args => `plugin_manager ${JSON.stringify(args)}${pluginTail}`;

function request(reason, zh, toolName = 'pwsh') {
  return Object.freeze({
    toolName, reason,
    displayReason: zh ? Object.freeze({en: 'Example English display', zh}) : undefined,
  });
}

function pendingApproval(fields = {}) {
  return {
    ...request(`${auto}: Approval is required`),
    kind: 'approval',
    sessionId: 'example-session',
    key: 'approval:example',
    callId: 'example-call',
    answerable: true,
    answer: () => assert.fail('selection and rendering must never answer an approval'),
    ...fields,
  };
}

function loadClient() {
  const modules = [];
  vm.runInNewContext(source, {
    window: {__ModuleLoader__: {load: module => modules.push(module)}},
  }, {timeout: 1000, filename: '../client.js'});
  assert.equal(modules.length, 1);
  return modules[0];
}

// Model the caller-owned cleanup of Cordis effects, events and slot injections.
function mountClient(initialLocale = 'en') {
  let active = initialLocale;
  const root = new Set();
  let scope = root;
  const listeners = new Set();
  const dictionaries = new Map();
  const registrations = new Set();

  function own(cleanup, owner = scope) {
    function dispose() {
      if (owner.delete(dispose)) cleanup();
    }
    owner.add(dispose);
    return dispose;
  }

  function inScope(owner, start) {
    const previous = scope;
    scope = owner;
    try {
      return start();
    } finally {
      scope = previous;
    }
  }

  function disposeScope(owner) {
    for (const dispose of Array.from(owner).reverse()) dispose();
  }

  loadClient().factory().apply({
    effect(start) {
      const cleanup = start();
      if (typeof cleanup === 'function') return own(cleanup);
    },
    on(event, handler) {
      assert.equal(event, 'locale/change');
      const owner = scope;
      const listener = value => inScope(owner, () => handler(value));
      listeners.add(listener);
      return own(() => listeners.delete(listener));
    },
    locale: {
      getLocale: () => ({active}),
      register(namespace, language, values) {
        const key = `${namespace}/${language}`;
        assert.equal(dictionaries.has(key), false, `duplicate locale ${key}`);
        dictionaries.set(key, values);
        return () => dictionaries.delete(key);
      },
    },
    slots: {
      inject(_slotName, start) {
        const child = new Set();
        const dispose = own(() => disposeScope(child));
        inScope(child, start);
        return dispose;
      },
      register(options, handler) {
        assert.equal(options.name, 'conversation.composer');
        const registration = {options, handler};
        registrations.add(registration);
        return own(() => registrations.delete(registration));
      },
    },
  });

  function match(pendingInteraction, sessionId = 'example-session') {
    assert(registrations.size <= 1, 'multiple approval composers registered');
    const [registration] = registrations;
    if (!registration) return null;
    const matched = registration.options.select({sessionId, pendingInteraction});
    return matched == null ? null : {matched, registration};
  }

  return {
    match,
    registrationCount: () => registrations.size,
    dictionaryCount: () => dictionaries.size,
    listenerCount: () => listeners.size,
    changeLocale(next) {
      active = next;
      for (const handler of listeners) handler({active});
    },
    render(pendingInteraction) {
      const selection = match(pendingInteraction);
      if (!selection) return null;
      const {matched, registration: {options, handler}} = selection;
      return handler({
        matched,
        t(key) {
          const language = /^zh(?:-|$)/i.test(active) ? 'zh' : 'en';
          const dictionary = dictionaries.get(`${options.locale}/${language}`);
          assert.equal(typeof dictionary?.[key], 'string', `missing locale key ${key}`);
          return dictionary[key];
        },
        renderFactorySlot(name, props) {
          assert.equal(name, 'conversation.approval.card');
          return props;
        },
      });
    },
    dispose: () => disposeScope(root),
  };
}

test('bundle, patch and browser module agree on package identity and supported DSH releases', () => {
  assert.equal(manifest.name, '@cui-2017/dsh-approval-zh');
  assert.equal(manifest.engines.dsh, '0.4.0-rc.1 || 0.4.0-rc.2');
  assert.equal(manifest.dsh.bundle.patch, './cordis.patch.yml');
  assert.equal(manifest.exports['./client'], './client.js');
  assert.equal(manifest.dsh.client.platform, 'web');
  const names = [...patch.matchAll(/^\s*(?:-\s*)?name:\s*['"]?([^'"\s#]+)['"]?\s*$/gm)];
  assert.deepEqual(names.map(([, name]) => name), [manifest.name]);
  assert.equal(loadClient().id, manifest.name);
});

test('automatic-review denial translates known reasons and retains the exact original', () => {
  const raw = `${auto}: Target is outside the task scope.`;
  const input = request(raw, 'Auto review 拒绝了此调用：Target is outside the task scope.');
  const parts = displayParts(input);
  assert.match(parts.title, /自动审查未放行/);
  assert.match(parts.detail, /完全权限.*\n目标超出/);
  assert.equal(parts.original, raw);
  assert.doesNotMatch(formatDisplay(input), /Auto review/);
  assert.match(formatDisplay(request(auto, 'Auto review 拒绝了此调用。')), /未提供具体理由/);
});

test('an unfamiliar reason stays verbatim and an unsupported tool leaves the native display in place', () => {
  const detail = 'Delete C:\\示例\\notes? Not authorized to send data.';
  const formatted = formatDisplay(request(`${auto}: ${detail}`));
  assert(formatted.includes(detail));
  assert.match(formatted, /删除或覆盖/);
  assert.match(formatted, /敏感内容/);
  assert.equal(formatDisplay(request('Example vendor reason', null, 'vendor.tool')), undefined);
});

test('local escalation preserves Chinese filenames and distinguishes the requested scopes', () => {
  const body = '需要新建“只读副本🧭”。';
  for (const [prefix, mode, title] of [
    [full, 'danger-full-access', /申请完全权限/],
    [workspace, 'workspace-write', /申请工作区内修改权限/],
  ]) {
    const raw = `${prefix}${body}`;
    const input = request(raw, `允许本次操作使用 ${mode} 权限：${body}`);
    const formatted = formatDisplay(input);
    assert(formatted.includes(body));
    assert.match(formatted, title);
    assert(!formatted.includes(mode));
    assert.equal(displayParts(input).original, raw);
  }
});

test('nonstandard Chinese local and remote summaries keep the audit reason visible', () => {
  for (const raw of [`${full}Please allow access.`, remote]) {
    const summary = '核对并覆盖示例目录';
    const formatted = formatDisplay(request(raw, summary));
    assert(formatted.includes(raw));
    assert(formatted.includes(summary));
  }
});

test('remote summaries suppress repetition only for exact host, directory and reason matches', () => {
  const localized = `允许本次操作在 example-host 的 ${directory} 中使用 workspace-write 权限：Please allow access.`;
  const formatted = formatDisplay(request(remote, localized));
  assert(formatted.includes('example-host'));
  assert(formatted.includes(directory));
  assert.doesNotMatch(formatted, /workspace-write/);
  for (const changed of [
    localized.replace('example-host', 'other-host'),
    localized.replace('目录 A', '目录 B'),
    localized.replace('Please allow access.', '删除文件'),
  ]) {
    assert(formatDisplay(request(remote, changed)).includes(remote));
  }
});

test('short mixed-language review notes keep the exact target and add a Chinese check', () => {
  for (const detail of ['Delete 资料', 'Upload 工作文件']) {
    const formatted = formatDisplay(request(`${auto}: ${detail}`));
    assert(formatted.includes('请核对'));
    assert(formatted.includes(detail));
  }
});

test('plugin installation names the target and persistent authorization for build scripts', () => {
  const args = {action: 'install_bundle', target: `${directory}\\审批.tgz`, approvedBuilds: ['example-build']};
  for (const raw of [pluginReason(args), full + pluginReason(args)]) {
    const input = request(raw, null, 'plugin_manager');
    const formatted = formatDisplay(input);
    assert.match(formatted, /安装并启用插件包/);
    assert(formatted.includes(args.target));
    assert.match(formatted, /持续授权/);
    assert(formatted.includes('example-build'));
    assert.match(formatted, /所有会话.*工作区沙箱外/);
    assert.equal(displayParts(input).original, raw);
  }
});

test('plugin management displays actual list, toggle, removal and exemption actions', () => {
  const target = '@example/approval-fixture';
  for (const [args, expected] of [
    [{action: 'list_bundles', limit: 25}, /查看插件包列表/],
    [{action: 'set_plugin', target, enabled: true}, /切换插件状态.*启用/],
    [{action: 'set_bundle', target, enabled: false}, /切换插件包状态.*停用/],
    [{action: 'install_bundle', target, enabled: false}, /安装插件包.*停用/],
    [{action: 'remove_bundle', target}, /移除插件包/],
    [{action: 'set_version_exemption', target: `${target}@2.0.0`, runtimeVersion: '0.4.0-rc.2', acceptRisk: true}, /修改版本豁免/],
  ]) {
    const raw = pluginReason(args);
    const input = request(raw, null, 'plugin_manager');
    const formatted = formatDisplay(input);
    assert.match(formatted, expected);
    if (args.target) assert(formatted.includes(args.target));
    if (args.acceptRisk) assert(formatted.includes(JSON.stringify(args)));
    assert.equal(displayParts(input).original, raw);
  }
});

test('unrecognized and malformed plugin-manager messages preserve their text', () => {
  for (const raw of [
    pluginReason({action: 'unknown_action', target: '@example/approval-fixture'}),
    `plugin_manager {invalid json}${pluginTail}`,
  ]) {
    const input = request(raw, null, 'plugin_manager');
    const formatted = formatDisplay(input);
    assert(formatted.includes(raw));
    assert.doesNotMatch(formatted, /安装并启用插件包|移除插件包/);
    assert.equal(displayParts(input).original, raw);
  }
});

test('reversible encoding hints retain the input and never guess missing characters', () => {
  for (const malformed of ['ä¸­æ–‡', 'ä¸­æ\u0096\u0087', '\\u4e2d\\u6587']) {
    const raw = `${full}目录 ${malformed}`;
    const input = request(raw);
    const formatted = formatDisplay(input);
    assert(formatted.includes('仅供辨认　目录 中文'));
    assert(formatted.includes(`目录 ${malformed}`));
    assert.equal(displayParts(input).original, raw);
  }
  for (const detail of ['文件\ufffd', '目录\ud801']) {
    const formatted = formatDisplay(request(full + detail));
    assert(formatted.includes(detail));
    assert.match(formatted, /异常字符/);
    assert.doesNotMatch(formatted, /仅供辨认/);
  }
  for (const detail of ['中文🧭𠀋', '打开 Café 的图表', directory]) {
    assert.doesNotMatch(formatDisplay(request(full + detail)), /异常字符/);
  }
});

test('Chinese locale variants select the native card and switching to English removes the override', t => {
  const client = mountClient('en');
  t.after(() => client.dispose());
  const pending = pendingApproval();

  assert.equal(client.match(pending), null);
  client.changeLocale('zh-CN');
  const selected = client.match(pending);
  assert.equal(selected.registration.options.priority, 0.5);
  assert.equal(client.registrationCount(), 1);
  assert.equal(client.render(pending).warning.label, '查看原文');
  client.changeLocale('zh-Hans');
  client.changeLocale('zh-Hans');
  assert.equal(client.registrationCount(), 1);
  client.changeLocale('en-US');
  assert.equal(client.match(pending), null);
  client.changeLocale('zh');
  assert.equal(client.registrationCount(), 1);
  assert.equal(client.render(pending).warning.label, '查看原文');
});

test('unloading removes composers, dictionaries and listeners in either language', () => {
  for (const initial of ['zh-CN', 'en']) {
    const client = mountClient(initial);
    const pending = pendingApproval();
    assert.equal(client.registrationCount(), initial === 'en' ? 0 : 1);
    assert.equal(client.dictionaryCount(), 2);
    assert.equal(client.listenerCount(), 1);

    client.dispose();
    assert.equal(client.registrationCount(), 0);
    assert.equal(client.dictionaryCount(), 0);
    assert.equal(client.listenerCount(), 0);
    client.changeLocale('zh');
    assert.equal(client.match(pending), null);
    assert.equal(client.registrationCount(), 0);
  }
});

test('only standard same-session tool approvals with supported reasons are overridden', t => {
  const client = mountClient('zh');
  t.after(() => client.dispose());
  const pending = pendingApproval();
  assert(client.match(pending));
  for (const invalid of [
    {kind: 'question'}, {sessionId: 'another-session'}, {kind: 'app-approval'},
    {answer: null}, {answerable: undefined}, {key: 'other:example'}, {toolName: ''},
    {reason: 123}, {callId: 6}, {toolName: 'vendor.tool', reason: 'Example vendor reason'},
  ]) {
    assert.equal(client.match({...pending, ...invalid}), null);
  }
  assert.equal(client.match(undefined), null);
  assert.equal(client.match(pending, ''), null);
  assert.equal(client.match(pending, 'another-session'), null);
});

test('the native card exposes the exact audit reason even when a Chinese summary differs', t => {
  const client = mountClient('zh');
  t.after(() => client.dispose());
  const input = request(`${full}  Example condition.\r\nSecond line. `, '核对示例对象后再继续');
  const pending = Object.freeze(pendingApproval(input));
  const card = client.render(pending);

  assert.match(card.description, /核对示例对象/);
  assert(card.description.includes(input.reason));
  assert.equal(card.warning.title, '原始事由');
  assert.equal(card.warning.detail, input.reason);
  assert.equal(pending.reason, input.reason);
  assert.equal(pending.displayReason, input.displayReason);
});

test('long audit reasons stay intact and selecting or rendering never answers', t => {
  const client = mountClient('zh');
  t.after(() => client.dispose());
  const raw = `${full}示例开始\r\n${'示例段落🧭𠀋\n'.repeat(1500)}示例结束 `;
  const input = request(raw, '核对完整的示例说明');
  const calls = [];
  const pending = Object.freeze(pendingApproval({...input, answer: value => calls.push(value)}));

  assert(formatDisplay(input).endsWith(raw));
  assert(client.match(pending));
  assert.deepEqual(calls, []);
  const card = client.render(pending);
  assert(card.description.endsWith(raw));
  assert.equal(card.warning.detail, raw);
  assert.deepEqual(calls, []);
});

test('rc.2 review, remote host and plugin-manager messages render through the native card', t => {
  const client = mountClient('zh-CN');
  t.after(() => client.dispose());
  const pluginMessage = pluginReason({action: 'list_bundles'});
  const cases = [
    [request(`${auto}: Target is outside the task scope.`, 'Auto review 拒绝了此调用：Target is outside the task scope.'), /自动审查未放行/, /目标超出本次任务范围/],
    [request(auto, 'Auto review 拒绝了此调用。'), /自动审查未放行/, /未提供具体理由/],
    [request(remote, `允许本次操作在 example-host 的 ${directory} 中使用 workspace-write 权限：Please allow access.`), /申请工作区内修改权限/, /example-host.*请求授予访问权限/],
    [request(full + pluginMessage, `允许本次操作使用 danger-full-access 权限：${pluginMessage}`, 'plugin_manager'), /申请完全权限/, /查看插件包列表/],
  ];
  for (const [input, title, description] of cases) {
    const card = client.render(pendingApproval(input));
    assert.match(card.title, title);
    assert.match(card.description, description);
    assert.equal(card.warning.detail, input.reason);
  }
});

test('plugin-management approvals use the same original-reason and answerability contract', t => {
  const client = mountClient('zh');
  t.after(() => client.dispose());
  const raw = pluginReason({action: 'remove_bundle', target: '@example/approval-fixture'});
  const pending = pendingApproval({toolName: 'plugin_manager', reason: raw, callId: undefined, answerable: false});
  const card = client.render(pending);
  assert.match(card.description, /移除插件包/);
  assert.equal(card.warning.detail, raw);
  assert.equal(card.canAnswer(), false);
  assert.equal(card.callId, undefined);
  assert.equal(card.remember, undefined);
});

test('native allow-once and reject preserve request identity, outcome and promise', async t => {
  for (const [button, outcome] of [['onAllow', 'allowed-once'], ['onReject', 'rejected']]) {
    const client = mountClient('zh');
    t.after(() => client.dispose());
    const calls = [];
    const result = Promise.resolve('example answer result');
    const pending = pendingApproval({
      answer(value) {
        assert.equal(this, pending);
        calls.push(value);
        this.answerable = false;
        return result;
      },
    });
    const answer = pending.answer;
    const card = client.render(pending);

    assert.deepEqual(calls, []);
    assert.equal(card.requestKey, pending.key);
    assert.equal(card.callId, pending.callId);
    assert.equal(card.warning.label, '查看原文');
    assert.equal(card.warning.detail, pending.reason);
    assert.equal(card.remember, undefined);
    assert.equal(card.canAnswer(), true);
    assert.equal(card[button](), result);
    assert.equal(await result, 'example answer result');
    assert.deepEqual(calls, [outcome]);
    assert.equal(card.canAnswer(), false);
    assert.equal(pending.answer, answer);
  }
});

test('a native answer rejection propagates the original error without retrying', async t => {
  const client = mountClient('zh');
  t.after(() => client.dispose());
  for (const [button, outcome] of [['onAllow', 'allowed-once'], ['onReject', 'rejected']]) {
    const calls = [];
    const failure = new Error('Example native answer failure');
    const pending = pendingApproval({
      async answer(value) {
        calls.push(value);
        throw failure;
      },
    });
    const card = client.render(pending);
    assert.deepEqual(calls, []);
    await assert.rejects(card[button](), error => error === failure);
    assert.deepEqual(calls, [outcome]);
  }
});
