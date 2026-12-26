// #84019: a stopped distro started from outside Orca must get its waiting automatic move. Automatic moves come from the QA switch, the real rollout percent isn't covered. No agent, no sign-in
import * as q from './lib.mjs'
import { app } from './repoint.mjs'
import { asPrerelease, presence } from './released.mjs'
import { cases, verdict } from './mv.mjs'
import { page, paths, quit, record, watch } from './settle.mjs'
const { step, log, js, sleep } = q, OFF = { ORCA_WSL_MOVE_AUTO: '0' }, AUTO = { ORCA_QA_WSL_AUTO_MOVE_STAGE2: 'on' }, short = (x, n = 2500) => JSON.stringify(x)?.slice(0, n)
// with WSL projects offline a restored terminal or file doesn't start the distro; `d` runs without that, and without terminals
let ON = { ...AUTO, ORCA_QA_WSL_BRIDGE_OFFLINE: 'on' }
const up = () => q.running().split(',').includes('qarun'), setup = (t) => { throw new Error('SETUP: ' + t) }
const who = () => q.ps(`Get-CimInstance Win32_Process | ? { $_.Name -match '^(wsl|wslhost|wslrelay|bash)' } | % { $p=$_; $o=Get-CimInstance Win32_Process -Filter "ProcessId=$($p.ParentProcessId)"; "$($p.CreationDate.ToString('HH:mm:ss')) $($p.CommandLine) <- $($o.Name) $($o.CommandLine)" }`).split(/\r?\n/).map((l) => l.slice(0, 500)).join('\n')
const away = async () => log('window visible, idle seconds ' + short(await q.mainJs(`const e=require('electron');return [e.BrowserWindow.getAllWindows().map(w=>w.isVisible()),e.powerMonitor.getSystemIdleTime()]`).catch(String)))
async function stop() { for (let i = 0; i < 5 && up(); i++) log('terminate ' + (await q.stopDistro('qarun'))); if (up()) setup('the distro does not stay stopped') }
/** the project from Windows, no host, WSL hosts on as by default, nothing moved yet */
async function begin(tag, w, no = false, shut = false) {
  q.hold('qarun'); log(q.guest('qarun', 'guest-811.sh', w, 'unused' + w, '', '')); asPrerelease()
  await step('start app', () => q.startApp(tag, OFF)); await step('settings', q.basics); log('WSL hosts on ' + await js(`await g().updateSettings({experimentalWslHosts:true});await zz(2000);return g().settings.experimentalWslHosts`))
  const r = await step('add project', () => js(`const r=await g().addRepoPath(A.p,'git');await zz(4000);const w=g().worktreesByRepo[r.id];g().setActiveView('terminal');g().setActiveWorktree(w[0].id);await zz(3000);return w.map(w=>w.path)`, { p: paths(w)[0] })); if (!Array.isArray(r)) setup('project not added')
  if (no) { log('Not now, saved with the call the button makes ' + short(await js(`return await window.api.wslMove.orchestratorUserAction({distro:'qarun',action:'not-now'}).catch(e=>'ERR '+e.message)`))); await sleep(4000); if (!/not-now/.test(String(record(tag)))) setup('Not now was not saved: ' + record(tag)) }
  if (shut) log('terminals closed ' + short(await js(`for(const l of Object.values(g().tabsByWorktree))for(const t of [...l])g().closeTab(t.id);await zz(3000);return [g().activeWorktreeId,Object.values(g().tabsByWorktree).flat().length]`)))
  await sleep(6000); log('before ' + short(await page())); await quit(); await q.killApp().catch(() => '')
}
async function stopped(tag, w, t) {
  let at = null; const t0 = Date.now(); while (Date.now() - t0 < 660000) { if (up()) { at = Math.round((Date.now() - t0) / 1000); log(`qarun runs after ${at} s; processes\n${who()}`); break } await sleep(2000) }
  verdict(`${t}: qarun stays stopped for 11 min`, at === null, at === null ? q.running() : `it runs after ${at} s`); const s = await page().catch(String); log('after 11 min ' + short(s)); await q.shot(tag + '-stopped')
  verdict(`${t}: no host and no move while it is stopped`, !!s.paths?.includes(paths(w)[0]) && !s.paths.includes(paths(w)[1]) && s.hosts?.length === 0, [s.paths, s.hosts, record(tag)]); return at === null
}
async function outside(tag, w, t, moves) {
  if (up()) setup('qarun runs before it is started from outside'); q.hold('qarun'); const t0 = Date.now(); log('qarun started from outside Orca: ' + q.running()); await away()
  const m = await watch(tag, w, moves ? 720000 : 660000, (x) => x, true), took = Math.round((Date.now() - t0) / 1000); await sleep(15000); const s = await page().catch(String); log('at the end ' + short(s)); await q.shot(tag + '-end')
  if (moves) verdict(`${t}: the host is added and the project moves by itself`, m && !s.paths?.includes(paths(w)[0]) && s.hosts?.includes('qarun=ready'), m ? `moved ${took} s after the distro was started; ${short([s.paths, s.hosts])}` : [s.paths, s.hosts, record(tag)])
  else verdict(`${t}: nothing moves in 11 min`, !m && !!s.paths?.includes(paths(w)[0]), [took, s.paths, s.hosts, record(tag)])
}
const all = {
  async a() { const t = 'stopped from the start', tag = 'soa', w = 'soa1'; await begin(tag, w); await stop(); await step('start, window hidden', () => q.startApp(tag, ON)); await away(); if (await stopped(tag, w, t)) await outside(tag, w, t, true) },
  async b() {
    const t = 'seen running first', tag = 'sob', w = 'sob1'; await begin(tag, w); if (!up()) q.hold('qarun'); await step('start, qarun running', () => q.startApp(tag, ON)); log('user counted as present (visible window and no idle time, both replaced in the check) ' + short(await presence(true))); await sleep(90000)
    const s = await page(); log('present for 90 s ' + short(s)); if (s.paths.includes(paths(w)[1])) setup('it moved before the user counted as present'); if (!up()) setup('qarun was not running while Orca was open')
    await stop(); log('window hidden again, real values ' + short(await presence(false))); await away(); if (await stopped(tag, w, t)) await outside(tag, w, t, true)
  },
  async d() { const t = 'stopped from the start, WSL projects not offline, no terminals', tag = 'sod', w = 'sod1'; ON = AUTO; await begin(tag, w, false, true); await stop(); await step('start, window hidden', () => q.startApp(tag, ON)); await away(); if (await stopped(tag, w, t)) await outside(tag, w, t, true) },
  async c() { const t = 'Not now', tag = 'soc', w = 'soc1'; await begin(tag, w, true); await stop(); await step('start, window hidden', () => q.startApp(tag, ON)); await away(); if (await stopped(tag, w, t)) await outside(tag, w, t, false) }
}
export async function run(...names) { app(); await cases(...names.map((n) => [n, all[n]])) }
