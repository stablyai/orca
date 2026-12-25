// #81177: worktrees made with plain git, shown only through the app-wide setting, before and after a move
import * as q from './lib.mjs'
import { app } from './repoint.mjs'
import { openIt } from './drafts.mjs'
const { step, log, js, guest } = q, OFF = { ORCA_WSL_MOVE_AUTO: '0' }
const look = (t) => step(t, () => js(`const s=g();return {appWide:s.settings.worktreeVisibilityDefaults,projects:s.repos.map(r=>[r.path,r.executionHostId||'local',{own:r.externalWorktreeVisibility,old:r.externalWorktreeVisibilityLegacy},(s.worktreesByRepo[r.id]||[]).map(w=>w.path)]),tabs:Object.entries(s.unifiedTabsByWorktree).filter(([,v])=>v.length).map(([k,v])=>[k.replace(/^.*?::/,''),v.map(t=>t.contentType+':'+t.label)]),sidebar:[...document.querySelectorAll('[data-worktree-id]')].filter(e=>e.offsetParent).map(e=>e.innerText.replace(/\\n+/g,' | ').slice(0,60)),hiding:document.body.innerText.match(/Hiding \\d+ discovered[^\\n]*/g)}`), 5000)
const file = (p, sep) => js(`const w=Object.values(g().worktreesByRepo).flat().find(w=>w.path.replace(/\\\\/g,'/').toLowerCase()===A.p.replace(/\\\\/g,'/').toLowerCase());if(!w)return 'NOT LISTED '+A.p;g().setActiveView('terminal');g().setActiveWorktree(w.id);await zz(5000);await g().openFile({filePath:w.path+A.sep+'a.txt',relativePath:'a.txt',worktreeId:w.id,language:'plaintext',mode:'edit'});await zz(3000);return [w.path,[...document.querySelectorAll('.monaco-editor .view-lines')].filter(e=>e.offsetParent).map(e=>e.innerText)]`, { p, sep })
export async function run() {
  app(); const id = Date.now().toString(36).slice(-4), w = 'o' + id, tag = 'ow' + id, T = 'to' + id, U = (p) => `\\\\wsl.localhost\\qarun\\home\\u\\${w}\\${p}`, L = (p) => `/home/u/${w}/${p}`
  try {
    q.hold('qarun'); log(guest('qarun', 'guest-811.sh', w, T, 'driveout', '')); log(q.wsl('-d', 'qarun', '-u', 'u', '--', 'bash', '-c', `cd ~/${w}/cw && git worktree add -q -b inout ~/${w}/inout && git worktree add -q -b notab ~/${w}/notab; cd ~/${w}/ok && git worktree add -q -b okout ~/${w}/okout; git worktree list`))
    await step('start app', () => q.startApp(tag, OFF)); await step('settings', q.basics); await step('app-wide show', () => js(`await g().updateSettings({worktreeVisibilityDefaults:{external:'show'}});await zz(1500);return g().settings.worktreeVisibilityDefaults`))
    for (const p of ['cw', 'ok']) await step('add ' + p, () => js(`const r=await g().addRepoPath(A.p,'git');await zz(2000);await g().fetchWorktrees(r.id);await zz(3000);return [r.externalWorktreeVisibility,(g().worktreesByRepo[r.id]||[]).map(w=>w.path)]`, { p: U(p) }))
    await step('ok: its own choice is hide', () => js(`const r=g().repos.find(r=>/ok$/.test(r.path));await g().updateRepo(r.id,{externalWorktreeVisibility:'hide'});await g().fetchWorktrees(r.id);await zz(3000);return (g().worktreesByRepo[r.id]||[]).map(w=>w.path)`))
    await step('file in the inside worktree', () => file(U('inout'), '\\')); await step('file in the drive worktree', () => file(`C:\\${T}\\driveout`, '\\')); await q.sleep(4000); const b = await look('BEFORE'); await q.shot(tag + '-before')
    await step('add host', () => q.addHost('qarun'), 300); await step('move', () => q.moveAll('qarun'), 2000); await q.leaveSettings(); await q.sleep(8000); const a = await look('AFTER THE MOVE'); await q.shot(tag + '-after')
    const want = [L('inout'), L('notab'), `/mnt/c/${T}/driveout`], has = (o) => JSON.stringify(want.map((p) => !!o?.projects?.some((x) => x[3].includes(p)))), hid = (o) => !o?.projects?.some((x) => x[3].some((p) => /okout$/.test(p)))
    log(`RESULT after the move: listed [inside with tab, inside without tab, on C: with tab] ${has(a)}, own hide kept ${hid(a)}, hiding line ${JSON.stringify(a?.hiding)}`)
    for (const p of [want[0], want[2]]) await step('open ' + p, () => file(p, '/')); await q.shot(tag + '-open')
    log(await q.quitApp()); await step('start again', () => q.startApp(tag, OFF)); await q.sleep(15000); const r = await look('AFTER A RESTART'); log(`RESULT after a restart: listed ${has(r)}, own hide kept ${hid(r)}, hiding line ${JSON.stringify(r?.hiding)}`); await q.shot(tag + '-restart')
    // the rule is now the project's own on the host; the host's default is not read any more
    log(await q.quitApp())
  } catch (e) { log('CASE THREW ' + e.stack); await q.killApp() } process.exit(0)
}
