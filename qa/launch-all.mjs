// the check at launch covers every distro with unmoved projects, not only the open project's: a Windows project is open, two distros without a host hold one project each. Nobody opens them
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import * as q from './lib.mjs'
import { app } from './repoint.mjs'
import { asPrerelease, moveRecords, presence } from './released.mjs'
import { openIt } from './drafts.mjs'
import { terminal } from './bridge-drop.mjs'
import { follow } from './move-states.mjs'
import { cases, verdict } from './mv.mjs'
const { step, log, js, sleep } = q, DS = ['qarun', 'qastop'], J = (x, n = 1500) => String(JSON.stringify(x)).slice(0, n), up = (d) => q.running().split(',').includes(d), ON = { ORCA_QA_WSL_AUTO_MOVE_STAGE2: 'on' }
const facts = () => js(`return {repos:g().repos.map(r=>[r.path,r.executionHostId??'local']),active:(g().activeWorktreeId||'').replace(/^.*?::/,''),on:g().settings.experimentalWslHosts,hosts:(await window.api.runtimeEnvironments.wslHosts.getStatuses().catch(()=>[])).map(x=>[x.distro,x.state])}`).catch(() => null)
async function stop(d) { for (let i = 0; i < 5 && up(d); i++) await q.stopDistro(d); if (up(d)) throw new Error(`SETUP: ${d} does not stay stopped`) }
const AWAY = () => q.mainJs(`const e=require('electron');for(const w of e.BrowserWindow.getAllWindows())delete w.isVisible;e.powerMonitor.getSystemIdleTime=()=>9999;return e.BrowserWindow.getAllWindows().map(w=>w.isVisible())`)
const phone = (w) => { try { const f = q.stateFiles(w).find((x) => /wsl-move-phone-hold\.json$/.test(x)); return f ? readFileSync(f, 'utf8').replace(/\s+/g, ' ').slice(0, 300) : 'no file' } catch (e) { return String(e.code ?? e) } }
/** kind: both | one (qastop is stopped) | user (user there, then away with work in qarun) | toggle (WSL hosts off at the start) */
async function one(name, kind) {
  const w = 'la' + Date.now().toString(36).slice(-5), WIN = `C:\\qa-${w}\\win`, U = (d) => `\\\\wsl.localhost\\${d}\\home\\u\\${w}\\cw`, moved = (f, d) => !!f?.repos && f.repos.some(([p, h]) => p === `/home/u/${w}/cw` && decodeURIComponent(h).includes(d)) && !f.repos.some(([p]) => p === U(d))
  mkdirSync(WIN, { recursive: true }); writeFileSync(WIN + '\\a.txt', 'base win\n'); for (const a of [['init', '-q', '-b', 'main'], ['add', '-A'], ['-c', 'user.name=qa', '-c', 'user.email=qa@example.invalid', 'commit', '-qm', 'base']]) q.sh('git', ['-C', WIN, ...a])
  for (const d of DS) { q.hold(d); log(q.guest(d, 'guest-811.sh', w, 'unused' + w, '', '').slice(0, 160)) }
  await step('start app', () => q.startApp(w, { ORCA_WSL_MOVE_AUTO: '0' })); await step('settings', q.basics); for (const p of [...DS.map(U), WIN]) { const r = await step('project ' + p, () => q.addProject(p, 'git')); if (!r?.id || r.host !== 'local') throw new Error('SETUP: not added on this computer: ' + J(r)); if (p === WIN) await q.openWorkspace(r.id) }
  const want = kind !== 'toggle' && kind !== 'offon'; log('WSL hosts ' + await q.setBridge(want)); await sleep(5000); const f0 = await facts(); log('before the restart ' + J(f0)); if (f0.hosts.length || !!f0.on !== want) throw new Error('SETUP: a host is there already, or WSL hosts are not as wanted'); await step('quit', () => q.quitApp())
  for (const d of DS) if (kind === 'one' && d === 'qastop') await stop(d); else q.hold(d)
  let t0 = 0, S = null; globalThis.PAGE_UP = async () => { t0 = Date.now(); S = follow(w); log(kind === 'user' ? 'the user is there: ' + J(await presence(true)) : 'nobody is there, window visible: ' + J(await AWAY())) }; await step('start again, automatic moves allowed', () => q.startApp(w, ON)); globalThis.PAGE_UP = null
  const at = () => Math.round((Date.now() - t0) / 1000); let last = '', ph = ''; const first = {}, overlap = []
  const look = async () => { const f = await facts(), r = Object.fromEntries(DS.map((d) => [d, up(d)])), p = phone(w); if (p !== ph) { ph = p; log(`PHONE HOLD +${at()} s ${p}`) } if (!f?.repos || !f.hosts) return
    const busy = []; for (const d of DS) { const m = moved(f, d), h = f.hosts.find((x) => x[0] === d); if (h) first['host ' + d] ??= at(); if (m) first['moved ' + d] ??= at(); if (r[d]) first['up ' + d] ??= at(); if (h && !m) busy.push(d) } if (busy.length > 1) overlap.push(at()); const s = J([f.active, f.hosts, DS.map((d) => [d, moved(f, d)]), r]); if (s !== last) { last = s; log(`+${at()} s ${s}`) } }
  const watch = async (secs, end = () => false) => { const s0 = Date.now(); while (Date.now() - s0 < secs * 1000) { await look(); if (end()) return true; await sleep(1000) } return false }, got = (d) => first['moved ' + d] !== undefined, both = () => DS.every(got), rec = () => moveRecords(w).slice(0, 500)
  const order = () => { const [a, b] = [...DS].sort((x, y) => first['moved ' + x] - first['moved ' + y]); log(`second host listed before the first project was moved: ${first['host ' + b] < first['moved ' + a]}, both listed and unmoved at ${J(overlap.slice(0, 5))}`); const e = S.end(); verdict(`${name}: the two distros are never moving at the same time`, both() && e.everMoving.length === 2 ? !e.bothMovingAt.length : e.bothMovingAt.length ? false : null, { ...e, first }) }
  const a0 = await facts(); if (a0 && !a0.active.replaceAll('/', '\\').toLowerCase().endsWith('\\win')) log('NOTE another project is in front: ' + a0.active)
  if (kind === 'both') { await watch(780, both); for (const d of DS) verdict(`${name}: the project in ${d} moves by itself, nobody opened it`, got(d), { first, records: rec() }); order() }
  if (kind === 'one') {
    await watch(780, () => got('qarun') && at() > 700 || first['up qastop'] !== undefined); verdict(`${name}: the project in qarun moves by itself`, got('qarun'), { first, records: rec() }); verdict(`${name}: qastop stays stopped for ${at()} s`, first['up qastop'] === undefined, { first, records: rec() })
    if (first['up qastop'] === undefined) { q.hold('qastop'); const s = at(); log(`+${s} s qastop started from outside Orca`); await watch(780, () => got('qastop')); verdict(`${name}: after an outside start the project in qastop moves`, got('qastop'), { secondsAfterTheStart: got('qastop') ? first['moved qastop'] - s : null, first, records: rec() }) }
  }
  if (kind === 'toggle') { await watch(40); verdict(`${name}: nothing moves while WSL hosts are off`, !DS.some(got) && !Object.keys(first).some((k) => /^host/.test(k)), first); const s = at(); log(`+${s} s WSL hosts turned on: ` + await q.setBridge(true)); await watch(780, both); for (const d of DS) verdict(`${name}: turned on ${s} s after the page was up, the project in ${d} moves without a restart`, got(d), { secondsAfterTheSwitch: got(d) ? first['moved ' + d] - s : null, first, records: rec() }); order() }
  if (kind === 'offon') { // on, off as soon as the first distro is moving or a host is listed, on again 15 s later: the distro that was waiting is checked again
    await watch(30); const s = at(); log(`+${s} s WSL hosts on: ` + await q.setBridge(true)); await watch(25, () => S.history.some(([, l]) => l.some(([, k]) => k === 'moving')) || Object.keys(first).some((k) => /^host/.test(k))); const o = at(); log(`+${o} s WSL hosts off: ${await q.setBridge(false)}, seen so far ${J(first)} ${J(S.history.at(-1))}`); await watch(15); const n = at(), before = { ...first }; log(`+${n} s WSL hosts on again: ` + await q.setBridge(true)); await watch(780, both)
    for (const d of DS) verdict(`${name}: off ${n - o} s, on again ${n - s} s after the first time: the project in ${d} moves`, got(d), { secondsAfterTheSecondSwitch: got(d) ? first['moved ' + d] - n : null, movedBeforeIt: before['moved ' + d] !== undefined, first, records: rec() }); order()
  }
  if (kind === 'user') {
    await watch(420); verdict(`${name}: nothing moves in 7 min with the user there`, !DS.some(got) && !Object.keys(first).some((k) => /^host/.test(k)), { first, records: rec() }); log('open the project in qarun ' + J(await openIt(U('qarun'))).slice(0, 200)); await sleep(5000); await terminal(); await sleep(4000); await q.type('echo WORK-ON; sleep 3333'); const k = await q.win(); await k.press('Enter', 13); k.close(); await sleep(4000)
    const works = () => q.wsl('-d', 'qarun', '--', 'pgrep', '-fa', '^sleep 3333'); log('work in the terminal ' + works()); await q.shot('launch-work'); if (!/sleep 3333/.test(works())) throw new Error('SETUP: no running work in the terminal'); log(`+${at()} s the user leaves, window visible: ` + J(await AWAY())); const s = at(); await watch(900, () => got('qastop') && at() - s > 700)
    verdict(`${name}: qarun has running work, the project in qastop still moves`, got('qastop'), { secondsAfterTheUserLeft: got('qastop') ? first['moved qastop'] - s : null, first, records: rec() }); verdict(`${name}: the project with running work is not moved and its work still runs`, !got('qarun') && /sleep 3333/.test(works()), { work: works(), first })
  }
  await q.shot('launch-' + kind); log('STATES ' + J(S.end(), 4000)); log('MOVES\n' + moveRecords(w)); log('FIRST SEEN ' + J(first))
}
const NAMES = { both: 'both distros running', one: 'one distro stopped', user: 'user there, then away', toggle: 'WSL hosts turned on later', offon: 'WSL hosts on, off, on' }
export async function run(kind) { app(); asPrerelease(); await cases([kind, () => one(NAMES[kind], kind)]); await q.killApp().catch(() => ''); process.exit(0) }
