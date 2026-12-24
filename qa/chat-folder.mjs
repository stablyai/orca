// chats of a moved project keep their folder: one in the main folder inside the distro, one in a worktree on C:
import * as q from './lib.mjs'
import { app } from './repoint.mjs'
import { select } from './spellings.mjs'
const { step, log, js, guest } = q
const edits = (from) => q.agentLogAll().slice(from).map((l) => l.slice(0, 260)).join('\n') || 'none'
export async function run({ tag = 'cf', w = 'w71', T = 'trees71' } = {}) {
  app(); q.hold('qarun'); log('stand-in agent ' + q.buildAgent()); log(guest('qarun', 'guest-811.sh', w, T, 'wt', ''))
  const U = `\\\\wsl.localhost\\qarun\\home\\u\\${w}\\cw`, C = `C:\\${T}\\wt`, disk = () => log(`FILES C: ${q.ps(`(Get-ChildItem ${C}).Name -join ' '`)} | distro: ${q.wsl('-d', 'qarun', '-u', 'u', '--', 'ls', `/home/u/${w}/cw`).replace(/\s+/g, ' ')}`)
  await step('start app', () => q.startApp(tag)); await step('settings', q.basics)
  await step('add project', () => js(`const r=await g().addRepoPath(A.p,'git');await zz(1500);await g().updateRepo(r.id,{externalWorktreeVisibility:'show'});await g().updateProject('repo:'+r.id,{localWindowsRuntimePreference:{kind:'windows-host'}});await g().fetchWorktrees(r.id);await zz(2500);return g().worktreesByRepo[r.id].map(w=>w.path)`, { p: U }))
  for (const p of [U, C]) { await step('open ' + p, () => select(p)); for (let i = 0; i < 4; i++) { const r = await step('new chat', () => q.newChat('turn-1 edit-1'), 500); if (!/NOCARD|NOCHAT/.test(JSON.stringify(r))) break; await q.shot(`no-card-${i}`); await q.esc(); await q.sleep(4000) } await step('say', () => q.say('turn-1 edit-2'), 400) }
  log('AGENT BEFORE\n' + edits(0)); disk(); const from = q.agentLogAll().length
  await step('add host', () => q.addHost('qarun'), 300); await step('move', () => q.moveAll('qarun'), 2500); await q.leaveSettings(); await q.sleep(6000); await step('moved', () => q.moved(), 2500); await q.shot('moved')
  for (const phase of ['after the move', 'after a restart']) {
    if (phase !== 'after the move') { await step('quit', () => q.quitApp()); await step('start again', () => q.startApp(tag)); await q.sleep(12000) }
    for (const row of [0, 1]) { const at = q.agentLogAll().length; await step(`${phase}: open chat ${row}`, () => q.openMoved('cw', row), 700); await step('say', () => q.say(`turn-1 edit-${phase === 'after the move' ? 3 : 4}`, 8000), 500); await q.shot(`${phase.replace(/ /g, '-')}-${row}`); log(`AGENT ${phase}, chat ${row}\n` + edits(at)) }
    disk()
  }
  await step('rewind the last message', () => q.rewind('edit-4'), 600); disk(); await step('tabs', () => js(`return Object.entries(g().unifiedTabsByWorktree).map(([k,v])=>[k.replace(/^.*?::/,''),v.map(t=>t.contentType+':'+t.label)])`), 2000); log('AGENT AFTER\n' + edits(from)); await step('quit', () => q.quitApp()); process.exit(0)
}
