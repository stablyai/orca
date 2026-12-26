// #84019: a stopped distro started from outside Orca must get its waiting automatic move. Automatic moves come from the QA switch, the real rollout percent isn't covered. No agent, no sign-in
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import * as q from './lib.mjs'
import { openIt } from './drafts.mjs'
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
/** one log line in the built app each time a distro's automatic move is asked to take a step; nothing else in the app changes */
function noteChecks() {
  const dir = join(q.root, 'out/main'), hits = []
  for (const f of readdirSync(dir, { recursive: true }).filter((f) => /\.(js|cjs|mjs)$/.test(f))) { const file = join(dir, f), t = readFileSync(file, 'utf8'); if (!t.includes('project-restored')) continue; const n = [...t.matchAll(/async trigger\(([^)]*)\)\s*\{/g)]; for (const m of n) hits.push([file, m[0], m[1].split(',').map((a) => a.split('=')[0].trim())]) }
  log('places that ask for a step ' + short(hits)); if (hits.length !== 1) setup('the step function was not found exactly once')
  const [file, head, [distro, why]] = hits[0]; writeFileSync(file, readFileSync(file, 'utf8').replace(head, () => `${head}console.log('[qa] automatic move asked for a step',new Date().toISOString(),String(${distro}),String(${why}));`))
}
const checks = () => readdirSync(q.out).filter((f) => /^app-.*\.log$/.test(f)).sort().slice(-1).flatMap((f) => readFileSync(join(q.out, f), 'utf8').split(/\r?\n/).filter((l) => l.includes('[qa] automatic move')))
const all = {
  async first() {
    const t = 'no workspace open, not offline', tag = 'sof', w = 'sof1'; ON = AUTO; noteChecks(); await begin(tag, w, false, true); await stop(); await step('start, window hidden', () => q.startApp(tag, ON)); await away()
    for (let i = 0; i < 4; i++) { await sleep(30000); if (up()) setup('Orca started the distro') } log('steps asked while it was stopped ' + short(checks())); q.hold('qarun'); const t0 = Date.now(); log('qarun started from outside Orca: ' + q.running())
    let m = false; for (let i = 0; i < 25 && !m; i++) { m = await watch(tag, w, 60000, (x) => x, true); await away() }
    log(`RESULT ${t}: ${m ? `moved by itself ${Math.round((Date.now() - t0) / 1000)} s after the outside start` : 'NOT moved in 25 min'}; steps asked ${short(checks())}; record ${short(record(tag))}; ${short(await page().catch(String))}`); await q.shot('first-25-min'); if (m) return
    log('the project is opened now ' + short(await openIt(paths(w)[0]).catch(String), 300)); const o = Date.now(); for (let i = 0; i < 9 && !m; i++) { m = await watch(tag, w, 60000, (x) => x, true); await away() }
    log(`RESULT ${t}, after the project was opened: ${m ? `moved ${Math.round((Date.now() - o) / 1000)} s later` : 'NOT moved in 9 min'}; steps asked ${short(checks())}; record ${short(record(tag))}`); await q.shot('first-after-opening')
  },
  // #84202: the same with the distro running all the time, and after "Not now"
  async firstup() {
    const t = 'no workspace open, qarun running', tag = 'sou', w = 'sou1'; ON = AUTO; noteChecks(); await begin(tag, w, false, true); if (!up()) q.hold('qarun'); await step('start, window hidden', () => q.startApp(tag, ON)); if (!up()) setup('qarun does not run'); await away(); const t0 = Date.now()
    let m = false; for (let i = 0; i < 25 && !m; i++) { m = await watch(tag, w, 60000, (x) => x, true); await away() }
    verdict(`${t}: it moves by itself`, m, `${Math.round((Date.now() - t0) / 1000)} s; steps asked ${short(checks())}; record ${short(record(tag))}; ${short(await page().catch(String))}`); await q.shot('firstup-end')
  },
  async firstno() {
    const t = 'no workspace open, qarun running, Not now', tag = 'son', w = 'son1'; ON = AUTO; noteChecks(); await begin(tag, w, true, true); if (!up()) q.hold('qarun'); await step('start, window hidden', () => q.startApp(tag, ON)); if (!up()) setup('qarun does not run'); await away()
    let m = false; for (let i = 0; i < 25 && !m; i++) { m = await watch(tag, w, 60000, (x) => x, true); await away() }
    verdict(`${t}: nothing moves in 25 min`, !m, `steps asked ${short(checks())}; record ${short(record(tag))}; ${short(await page().catch(String))}`); await q.shot('firstno-end')
  },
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
