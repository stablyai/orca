// a chat whose agent runs INSIDE the distro (Linux stand-in, not the real CLI), before and after the project moves to the distro's host
import { join } from 'node:path'
import * as q from './lib.mjs'
import { app } from './repoint.mjs'
import { select } from './spellings.mjs'
const { step, log, js, guest } = q, root = (...a) => q.wsl('-d', 'qarun', '-u', 'root', '--', ...a)
const wp = (p) => `/mnt/${p[0].toLowerCase()}${p.slice(2).replaceAll('\\', '/')}`
const LOG = '/opt/qa-agent/claude-stand-in.jsonl.turns.log'
export async function run({ tag = 'cd', w = 'w73', T = 'trees73' } = {}) {
  app(); q.hold('qarun'); q.buildAgent()
  const out = join(q.bin, 'claude-linux')
  log('build: ' + q.sh(join(q.root, 'node_modules', 'bun', 'bin', 'bun.exe'), ['build', '--compile', '--target=bun-linux-x64', join(import.meta.dirname, 'stand-in-claude.cjs'), '--outfile', out], 240000).slice(-300))
  log('install: ' + root('bash', '-c', `mkdir -p /opt/qa-agent && cp '${wp(out)}' /opt/qa-agent/claude && chmod 755 /opt/qa-agent/claude && chown -R u /opt/qa-agent && ln -sf /opt/qa-agent/claude /usr/local/bin/claude; ls -l /opt/qa-agent /usr/local/bin`))
  log('version in the distro: ' + q.wsl('-d', 'qarun', '-u', 'u', '--', 'bash', '-lc', 'command -v claude; claude --version')); log(guest('qarun', 'guest-811.sh', w, T, 'wt', ''))
  const lines = () => q.wsl('-d', 'qarun', '-u', 'u', '--', 'bash', '-c', `cat ${LOG} 2>/dev/null`).trim().split('\n').filter(Boolean), win = () => { try { return q.agentLogAll().length } catch { return 0 } }
  const U = `\\\\wsl.localhost\\qarun\\home\\u\\${w}\\cw`, L = `/home/u/${w}/cw`, C = `C:\\${T}\\wt`, M = `/mnt/c/${T}/wt`
  let at = 0; const agent = (t) => { const l = lines(); log(`AGENT IN THE DISTRO, ${t}\n` + (l.slice(at).map((x) => x.slice(0, 260)).join('\n') || 'none') + `\nlines from a Windows agent: ${win()}`); at = l.length }
  const disk = () => log('FILES main: ' + q.wsl('-d', 'qarun', '-u', 'u', '--', 'ls', L).replace(/\s+/g, ' ') + ' | wt: ' + q.wsl('-d', 'qarun', '-u', 'u', '--', 'ls', M).replace(/\s+/g, ' '))
  const chats = () => js(`return (g().unifiedTabsByWorktree[g().activeWorktreeId]||[]).map(t=>[t.contentType,t.label])`)
  await step('start app', () => q.startApp(tag)); await step('settings', q.basics)
  await step('add project', () => js(`const r=await g().addRepoPath(A.p,'git');await zz(1500);await g().updateRepo(r.id,{externalWorktreeVisibility:'show'});const u=await g().updateProject('repo:'+r.id,{localWindowsRuntimePreference:{kind:'wsl',distro:'qarun'}});await g().fetchWorktrees(r.id);await zz(2500);return [g().worktreesByRepo[r.id].map(w=>w.path),u]`, { p: U }), 900)
  for (const p of [U, C]) {
    await step('open ' + p, () => select(p))
    for (let i = 0; i < 4; i++) { const r = await step('new chat', () => q.newChat('turn-1 edit-1'), 700); if (!/NOCARD|NOCHAT/.test(JSON.stringify(r))) break; await q.shot(`no-card-${i}`); await q.esc(); await q.sleep(4000) }
    await step('say', () => q.say('turn-1 edit-2'), 500); await q.shot('chat-before')
  }
  agent('before the move'); disk()
  await step('add host', () => q.addHost('qarun'), 300); await step('move', () => q.moveAll('qarun'), 2500); await q.leaveSettings(); await q.sleep(6000); await step('moved', () => q.moved(), 2500); await q.shot('moved')
  for (const [phase, n] of [['after the move', 3], ['after a restart', 5]]) {
    if (n === 5) { await step('quit', () => q.quitApp()); await step('start again', () => q.startApp(tag)); await q.sleep(12000) }
    for (const [i, p] of [L, M].entries()) {
      await step(`${phase}: open ${p}`, () => select(p)); log('tabs ' + JSON.stringify(await chats()))
      await step(`${phase}: old chat ${i}`, async () => /"chat|native-chat|agent/.test(JSON.stringify(await chats())) ? js(`const t=(g().unifiedTabsByWorktree[g().activeWorktreeId]||[]).find(t=>/chat|agent/.test(t.contentType));const e=[...document.querySelectorAll('[data-tab-id],[role=tab]')].find(e=>e.offsetParent&&e.innerText.trim()===t.label);e?.dispatchEvent(new PointerEvent('pointerdown',e0));e?.click();await zz(5000);return ['tab',!!e,document.body.innerText.slice(-300)]`) : q.openMoved('cw', i), 800)
      await step('say', () => q.say(`turn-1 edit-${n + i}`, 9000), 600); await q.shot(`${phase.replace(/ /g, '-')}-${i}`); agent(`${phase}, chat ${i}`)
    }
    disk()
  }
  await step(`open ${L}`, () => select(L)); await step('a new chat on the host', () => q.newChat('turn-1 edit-9'), 700); await q.shot('new-chat-on-host'); agent('new chat after the move'); disk()
  await step('quit', () => q.quitApp()); process.exit(0)
}
