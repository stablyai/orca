// the same project moved to the same WSL host from two Orca profiles, one after the other: the server has a project at that path already
import * as q from './lib.mjs'
import { app } from './repoint.mjs'
import { asPrerelease, presence } from './released.mjs'
import { during, moves, now, serverLogs } from './host-state.mjs'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
const { step, log, js, guest, sleep } = q, short = (x, n = 2500) => JSON.stringify(x)?.slice(0, n), OFF = { ORCA_WSL_MOVE_AUTO: '0' }
const calls = join(q.out, 'move-calls.log'), ON = { ORCA_QA_WSL_AUTO_MOVE_STAGE2: 'on', QA_MOVE_LOG: calls }
const rows = (w) => js(`return g().repos.filter(r=>r.path.includes(A.w)).map(r=>[r.path,r.executionHostId||'local',(g().worktreesByRepo[r.id]||[]).length])`, { w }).catch(String)
const onServer = (w) => js(`const r=await window.api.runtimeEnvironments.call({selector:'wsl:qarun',method:'repo.list'}).catch(String);return (r?.result?.repos||[r]).filter(x=>JSON.stringify(x).includes(A.w)).map(x=>x.path||x)`, { w }).catch(String)
const says = () => js(`return [...document.querySelectorAll('[role=dialog],[role=alertdialog],[data-sonner-toast],[data-testid=wsl-move-orchestrator-status]')].map(e=>e.innerText.replace(/\\n+/g,' | ').slice(0,600))`).catch(String)
const settings = async () => { const r = await js(`g().openSettingsPage();g().openSettingsTarget({pane:'servers',repoId:null,sectionId:'wsl-hosts'});await zz(4000);return document.querySelector('[data-settings-section="wsl-hosts"]')?.innerText.replace(/\\n+/g,' | ')`).catch(String); return r }
const end = async (t, tag, w) => { const l = await rows(w), s = await onServer(w); await q.shot(tag); log(`RESULT ${t}: Orca lists ${short(l)}; the server lists ${short(s)}; Orca says ${short(await says())}`); log(`${t}, Settings: ${short(await settings())}`); await q.shot(tag + '-settings'); await q.leaveSettings(); moves(tag, t); serverLogs(tag) }
const begin = async (tag, w, env) => { await step('start app', () => q.startApp(tag, env)); await step('settings', q.basics); await step('project', () => js(`const r=await g().addRepoPath(A.p,'git');await zz(3000);return g().worktreesByRepo[r.id].map(x=>x.path)`, { p: `\\\\wsl.localhost\\qarun\\home\\u\\${w}\\cw` })) }
export async function run(how) {
  app(); if (how === 'auto') asPrerelease(); const w = 't' + Date.now().toString(36).slice(-4), A = 'pa' + w, B = 'pb' + w; try {
    q.hold('qarun'); log(guest('qarun', 'guest-811.sh', w, 'unused' + w, '', '')); log('##### profile A, moved by the user'); await begin(A, w, OFF); await step('add host', () => q.addHost('qarun'), 300)
    log('answer ' + short(await during('move, profile A', () => q.moveAll('qarun')))); await end('profile A', A, w); await step('quit', () => q.quitApp()); await q.killApp().catch(() => ''); await sleep(3000); now('profile A closed')
    log(`##### profile B, new, ${how === 'auto' ? 'moved by Orca itself' : 'moved by the user'}`)
    if (how !== 'auto') { await begin(B, w, OFF); log('host added ' + short(await step('add host', () => q.addHost('qarun'), 300))); log('before the move ' + short([await rows(w), await onServer(w), await says()])); log('answer ' + short(await during('move, profile B', () => q.moveAll('qarun')))) }
    else { await begin(B, w, OFF); await step('quit', () => q.quitApp()); await q.killApp().catch(() => ''); await step('start, automatic moves on', () => q.startApp(B, ON)); log('user away ' + short(await presence(false)))
      const at = await during('move, profile B', async () => { log('host added ' + short(await step('add host', () => q.addHost('qarun'), 300))); const t = Date.now(); while (Date.now() - t < 480000) { if (/"\/home\/u/.test(short(await rows(w)))) return Date.now() - t; await sleep(3000) } return 'not moved in 8 minutes' }); log(`moved after ${at} ms`); log('calls\n  ' + (existsSync(calls) ? readFileSync(calls, 'utf8').trim().replaceAll('\n', '\n  ') : 'none')) }
    await sleep(6000); await end('profile B', B, w); await step('quit', () => q.quitApp()); await q.killApp().catch(() => ''); await step('restart', () => q.startApp(B, OFF)); await sleep(25000); log(`RESULT profile B after a restart: Orca lists ${short(await rows(w))}; the server lists ${short(await onServer(w))}; Orca says ${short(await says())}`); await q.shot(B + '-restart')
  } catch (e) { log('CASE THREW ' + e.stack); await q.shot('threw').catch(() => '') } try { await q.killApp() } catch {} process.exit(0)
}
