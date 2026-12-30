// The build embeds this self-contained factory in the browser client.
export function createDisplayParts() {
  // Presentation only. No tool arguments, history, storage, network or decision API.
  const toolNames = new Map([
    ['pwsh', '运行 PowerShell 命令'], ['bash', '运行终端命令'], ['write', '写入文件'],
    ['edit', '编辑文件'], ['apply_patch', '应用文件改动'], ['read', '读取文件'],
    ['cua_run_code', '操作桌面应用'], ['run_code', '运行程序'], ['plugin_manager', '管理插件'],
    ['web_fetch', '读取网页'], ['web_search', '搜索网页'], ['notify_phone', '发送手机通知'],
    ['terminal_send', '向终端输入内容'], ['schedule_create', '创建定时任务'], ['schedule_edit', '修改定时任务'],
  ]);
  const pluginActions = new Map([
    ['list_plugins', '查看插件列表'], ['list_bundles', '查看插件包列表'], ['set_plugin', '切换插件状态'],
    ['set_bundle', '切换插件包状态'], ['install_bundle', '安装插件包'], ['remove_bundle', '移除插件包'],
    ['list_version_exemptions', '查看版本豁免'], ['set_version_exemption', '修改版本豁免'],
  ]);
  const translations = new Map([
    ['run outside the sandbox', '请求在沙箱外执行。'], ['requires elevated permissions', '需要更高的权限。'],
    ['approval is required', '此操作需要你确认。'], ['please allow access', '请求授予访问权限。'],
    ['target is outside the task scope', '目标超出本次任务范围。'],
    ['the target is outside the workspace', '目标位于工作区外。'],
    ['the user has not authorized this action', '用户尚未授权此操作。'],
    ['explicit user approval is required', '此操作需要用户明确确认。'],
    ['insufficient user authorization', '现有用户授权不足。'], ['permission denied', '权限被拒绝。'],
  ]);
  const hasHan = text => /\p{Script=Han}/u.test(text);
  // Detect a run of at least two UTF-8 triples misread as Latin-1 or Windows-1252.
  const misread = /(?:[ãäåæçèé][\u0080-\u00bf€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ]{2}){2,}/u;
  const escaped = /(?:\\u[0-9a-fA-F]{4}){2,}/u;
  const broken = text => /\uFFFD|[\uD800-\uDFFF]/u.test(text) || escaped.test(text) || misread.test(text);
  function readingHint(text) {
    // Never rewrite a command, a path, the input, or the raw approval reason.
    // Only expose a separate reading aid for exact, reversible Han sequences.
    if (text.length > 8192 || /\uFFFD|[\uD800-\uDFFF]/u.test(text)) return '';
    const western = '€\u0081‚ƒ„…†‡ˆ‰Š‹Œ\u008dŽ\u008f\u0090‘’“”•–—˜™š›œ\u009džŸ';
    const recovered = text.replace(new RegExp(misread.source, 'gu'), run => {
      const bytes = Array.from(run, c => c.charCodeAt(0) < 256 ? c.charCodeAt(0) : 128 + western.indexOf(c));
      let result = '';
      for (let i = 0; i < bytes.length; i += 3) {
        const [a,b,c] = bytes.slice(i, i+3);
        if (b < 128 || c < 128 || b > 191 || c > 191) return run;
        result += String.fromCharCode(((a & 15) << 12) | ((b & 63) << 6) | (c & 63));
      }
      return /^\p{Script=Han}+$/u.test(result) ? result : run;
    }).replace(new RegExp(escaped.source, 'gu'), run => {
      const result = run.replace(/\\u([0-9a-fA-F]{4})/gu, (_, hex) => String.fromCharCode(parseInt(hex,16)));
      return /^\p{Script=Han}+$/u.test(result) ? result : run;
    });
    return recovered !== text ? `仅供辨认　${recovered}\n` : '';
  }
  const pluginTail = '. Profile changes persist across sessions; installed Host code runs outside the workspace sandbox.';

  function explainPlugin(text) {
    if (!text.startsWith('plugin_manager ') || !text.endsWith(pluginTail)) return;
    try {
      const data = JSON.parse(text.slice(15, -pluginTail.length));
      const action = data?.action === 'install_bundle' && data.enabled === undefined
        ? '安装并启用插件包' : pluginActions.get(data?.action);
      if (!action) return;
      const target = typeof data.target === 'string' && data.target ? `「${data.target}」` : '';
      const toggle = typeof data.enabled === 'boolean' ? (data.enabled ? '（启用）' : '（停用）') : '';
      const extras = Object.keys(data).some(key => !['action','target','enabled','limit','offset'].includes(key));
      const args = extras ? `\n请核对附加参数　${text.slice(15, -pluginTail.length)}` : '';
      const builds = data.approvedBuilds?.length ? '这会持续授权列出的安装脚本运行。' : '';
      return `${action}${target}${toggle}。${builds}插件配置更改会持续影响本配置的所有会话，安装的宿主代码在工作区沙箱外运行。${args}`;
    } catch { return; }
  }

  function describe(text, tool) {
    if (!text) return '';
    if (broken(text)) return `说明中有异常字符。请核对原始对象和命令，看不清时请拒绝。\n${readingHint(text)}原文　${text}`;
    const translated = translations.get(text.trim().replace(/[.!]$/, '').toLowerCase());
    if (translated) return translated;
    if (tool === 'plugin_manager') {
      const summary = explainPlugin(text);
      if (summary) return summary;
    }
    if (hasHan(text) && !/\b(?:delete|upload|remove|overwrite|send|external|private|credentials?|secrets?|[a-z]{2,}\s+[a-z]{2,}\s+[a-z]{2,})\b/i.test(text)) return text;
    // These are prompts to double-check, never an inferred verdict or a substitute for the reason.
    const checks = [];
    if (/\b(delete|deleting|deletion|destructive|overwrite|overwriting|remove|irreversible)\b/i.test(text)) checks.push('删除或覆盖的对象及恢复方式');
    if (/\b(credential[s]?|token[s]?|secret[s]?|sensitive|private|upload|external|send|exfiltration)\b/i.test(text)) checks.push('敏感内容和接收方');
    if (/\b(scope|target|directory|path|workspace|sandbox|outside)\b/i.test(text)) checks.push('目标和操作范围');
    if (/\b(authori[sz]\w*|permission[s]?|approval|consent|explicit\w*)\b/i.test(text)) checks.push('是否明确授权');
    return `请核对${checks.join('、') || '操作内容和影响'}，无法确认时请拒绝。\n原文　${text}`;
  }

  function localizedText(display) {
    const zh = typeof display === 'string' ? display : display?.zh ?? display?.['zh-CN'] ?? display?.['zh-Hans'];
    return typeof zh === 'string' && hasHan(zh) ? zh : '';
  }

  return function displayParts({toolName, reason, displayReason} = {}) {
    const raw = typeof reason === 'string' ? reason : '';
    const tool = typeof toolName === 'string' ? toolName : '';
    const label = toolNames.get(tool) || (tool ? `调用工具「${tool}」` : '执行此操作');
    const zh = localizedText(displayReason);
    const auto = tool && `Auto review denied tool "${tool}"`;
    const escalation = /^escalate sandbox to (danger-full-access|workspace-write)(: | on )/u.exec(raw);
    let title, body, detail, extra = '';
    if (auto && (raw === auto || raw.startsWith(auto + ': '))) {
      title = `自动审查未放行 · ${label}`;
      body = raw === auto ? '' : raw.slice(auto.length + 2);
      const prefix = 'Auto review 拒绝了此调用：';
      const local = zh.startsWith(prefix) ? zh.slice(prefix.length) : zh;
      if (local && local !== 'Auto review 拒绝了此调用。' && hasHan(local) && local !== body) {
        extra = body;
        body = local;
      }
      detail = '允许一次将以完全权限执行本次操作。\n' + (describe(body, tool) || '审查未提供具体理由。请核对操作和影响。');
    } else if (escalation) {
      const full = escalation[1] === 'danger-full-access';
      title = `申请${full ? '完全权限' : '工作区内修改权限'} · ${label}`;
      if (escalation[2] === ' on ') {
        // Do not parse a host or a directory by splitting on a colon or an English word.
        const marker = `使用 ${escalation[1]} 权限：`;
        const pos = zh.indexOf(marker);
        const message = zh.slice(pos + marker.length);
        detail = pos > 0 ? `${zh.slice(0, pos)}${full ? '使用完全权限。' : '使用工作区内修改权限。'}${describe(message, tool)}`
          : (zh || '请核对执行主机、目录和申请理由。');
        // Suppress the duplicate only if the *whole* audited host, directory and reason agree.
        const start = '允许本次操作在 ';
        const pair = pos > 0 && zh.startsWith(start) && zh.slice(0,pos).endsWith(' 中')
          ? zh.slice(start.length, pos - 2).split(' 的 ') : [];
        if (pair.length !== 2 || !pair[0] || !pair[1] ||
            raw !== `${escalation[0]}${pair[0]} in ${pair[1]}: ${message}`) extra = raw;
      } else {
        body = raw.slice(escalation[0].length);
        const prefix = `允许本次操作使用 ${escalation[1]} 权限：`;
        if (zh && !zh.startsWith(prefix)) {
          detail = broken(zh) ? describe(zh, tool) : zh;
          extra = raw;
        } else {
          if (zh.startsWith(prefix) && zh.slice(prefix.length) !== body) {
            extra = body;
            body = zh.slice(prefix.length);
          }
          detail = describe(body, tool) || '请核对本次操作的目标和权限。';
        }
      }
    } else if (zh) {
      title = `请求确认 · ${label}`;
      detail = broken(zh) ? describe(zh, tool) : zh;
      if (zh !== raw) extra = raw;
    } else if (raw && toolNames.has(tool) && (tool === 'plugin_manager' || !hasHan(raw) || broken(raw))) {
      title = `请求确认 · ${label}`;
      detail = describe(raw, tool);
    } else return;
    return {title, detail, original: raw, extra};
  };
}

export const displayParts = createDisplayParts();

export function formatDisplay(request) {
  const parts = displayParts(request);
  if (!parts) return;
  const {title, detail, extra} = parts;
  return `${title}\n${detail}${extra ? '\n原文　' + extra : ''}`;
}
