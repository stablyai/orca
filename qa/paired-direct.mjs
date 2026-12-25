// #82770: a second Orca on the same runner paired to the first one, with a project of the first Orca itself (a Windows folder), not of its WSL host. No agent involved
import * as H from './lib.mjs'
import * as C from './lib.mjs?second'
import { app } from './repoint.mjs'
import { texts } from './retired-texts.mjs'
import { pair, removedByCommand } from './paired.mjs'
import { spawnSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
const { step, log, sleep } = H, OFF = { ORCA_WSL_MOVE_AUTO: '0' }, short = (x) => JSON.stringify(x)?.slice(0, 900)
export async function run(...names) {
  app(); const w = 'd' + Date.now().toString(36).slice(-4), P = join(H.tmp, w, 'proj'), tag = 'dc' + w; try {
    mkdirSync(P, { recursive: true }); for (const f of ['a', 'b']) writeFileSync(join(P, f + '.txt'), `base ${f}\n`); for (const a of [['init', '-q', '-b', 'main'], ['add', '-A'], ['-c', 'user.name=qa', '-c', 'user.email=qa@example.invalid', 'commit', '-qm', 'base']]) spawnSync('git', a, { cwd: P, windowsHide: true })
    await step('start server Orca', () => H.startApp('dh' + w, OFF)); await step('settings', H.basics); log('project ' + short(await H.js(`const r=await g().addRepoPath(A.p,'git');await zz(4000);return g().worktreesByRepo[r.id].map(x=>x.path)`, { p: P })))
    await step('start client', () => C.startApp(tag, OFF)); await step('client settings', C.basics); log('paired ' + short(await pair())); await sleep(5000)
    const open = async () => { let r; for (let i = 0; i < 40; i++) { r = await C.js(`const n=p=>p.replace(/\\\\/g,'/').toLowerCase();const all=Object.entries(g().worktreesByRepo).flatMap(([k,v])=>v.map(x=>[x.id,x.path,x.hostId||x.executionHostId||g().repos.find(r=>r.id===k)?.executionHostId]));const x=all.find(x=>n(x[1])===n(A.p)&&/^runtime:/.test(x[2]||''));if(!x)return {all};g().setActiveView('terminal');g().setActiveWorktree(x[0],x[2]);return x`, { p: P }).catch(String); if (Array.isArray(r)) break; await sleep(2500) } log('project on the client ' + short(r)); if (!Array.isArray(r)) return false; await sleep(8000); return true }
    if (!await open()) { await C.shot('no-project'); return log('SETUP: the client does not show the project, no case run') }
    const T = texts({ X: C, tag, row: 'desk', w, dir: P + '\\', open, repair: (how = 'repair') => pair(how) })
    for (const n of names) { log(`##### ${n}`); try {
      if (n === 'control') { await T.type('a.txt', 'TEXTA' + w); await T.look('0 typed'); await T.restart('nothing disconnected'); await T.back(); await T.look('0 after a restart, never disconnected'); await T.clean('after 0') }
      else if (n === 'cli') await removedByCommand(T, tag, w, open)
      else if (n === 'six') { await T.six(); await step('server Orca ends', () => H.quitApp()); await H.killApp().catch(() => ''); await step('start, server gone', () => C.startApp(tag, OFF)); await sleep(20000); log('row ' + short(await T.page())); await T.remove('6 server unreachable') }
      else if (n === 'unreachable') {
        await T.type('a.txt', 'TEXTA' + w); if (!await T.disconnect()) { log('SETUP: no Disconnect, case not run'); continue } await step('server Orca ends', () => H.quitApp()); await H.killApp().catch(() => ''); await T.reconnect(); await T.look('11 Connect while the server is gone'); log('second Disconnect offered ' + await T.disconnect()); await T.look('11 disconnected again')
        await step('server Orca starts again', () => H.startApp('dh' + w, OFF)); await sleep(15000); await T.reconnect(); await sleep(8000); await T.look('11 connected, server back'); await T.restart('after 11'); await T.back(); await T.look('11 after a restart'); await T.clean('after 11') }
      else await T[n]() } catch (e) { log(`CASE ${n} THREW ${e.stack}`); await C.shot('threw-' + n).catch(() => '') } }
  } catch (e) { log('CASE THREW ' + e.stack) } finally { for (const X of [C, H]) try { await X.killApp() } catch {} process.exit(0) }
}
