// #82728: Orca's own check of a distro is skipped when nothing in it can move. The build logs each call of the check (QA_MOVE_LOG), nothing else is changed
import * as q from './lib.mjs'
import { app } from './repoint.mjs'
import { asPrerelease, presence } from './released.mjs'
import { server } from './idle-host.mjs'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
const { step, log, js, guest, sleep } = q, short = (x, n = 1500) => JSON.stringify(x)?.slice(0, n), OFF = { ORCA_WSL_MOVE_AUTO: '0' }
const file = join(q.out, 'move-calls.log'), ON = { ORCA_QA_WSL_AUTO_MOVE_STAGE2: 'on', QA_MOVE_LOG: file }
const calls = () => existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n') : [], since = (n) => calls().slice(n)
const count = (l, name) => l.filter((x) => new RegExp(`^\\S+ ${name} qarun( |$)`).test(x) && !/ said /.test(x)).length
const sum = (l) => ['trigger', 'mayHaveWork', 'prepareHost', 'preview', 'start'].map((n) => `${n} ${count(l, n)}`).join(', ')
const record = (tag) => q.stateFiles(tag).filter((f) => f.endsWith('wsl-move-orchestrator.json')).map((f) => { try { return Object.values(JSON.parse(readFileSync(f, 'utf8')).distros).map((r) => [r.distro, r.state]) } catch (e) { return String(e) } })
const hosts = () => js(`return (await window.api.runtimeEnvironments.wslHosts.getStatuses()).map(x=>[x.distro,x.state])`).catch(String), projects = () => js(`return g().repos.map(r=>[r.path,r.executionHostId||'local'])`).catch(String)
const say = async (t, tag, n) => { log(`${t}: calls\n  ${since(n).join('\n  ')}`); log(`RESULT ${t}: ${sum(since(n))}; record ${short(record(tag))}; hosts ${short(await hosts())}; projects ${short(await projects())}; server ${server()}`) }
const until = async (ok, ms, every = 2000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await ok()) return Date.now() - t; await sleep(every) } return null }
const movedNow = (w, P = `/home/u/${w}/cw`) => js(`return g().repos.some(r=>r.path===A.P)`, { P }).catch(() => false)
const cases = {
  // 1 and 4
  async connect(w, tag) {
    await step('start app', () => q.startApp(tag, ON)); await step('settings', q.basics); log('user away: ' + short(await presence(false))); let n = calls().length
    await step('add host', () => q.addHost('qarun'), 300); await sleep(60000); await say('1 host added, no project of the distro', tag, n)
    await step('quit', () => q.quitApp()); n = calls().length; await step('start again', () => q.startApp(tag, ON)); log('host ready after ' + await until(async () => /ready/.test(short(await hosts())), 180000)); await sleep(60000); await say('1 host connected at a start, no project of the distro', tag, n); await q.shot(tag + '-one')
    n = calls().length; const r = await step('add project', () => q.addProject(`\\\\wsl.localhost\\qarun\\home\\u\\${w}\\cw`, 'git')); log('open it ' + short(await js(`const r=g().repos.find(r=>r.path.includes(A.w));const x=(g().worktreesByRepo[r?.id]||[])[0];if(!x)return 'NO WORKTREE';g().setActiveView('terminal');g().setActiveWorktree(x.id);await zz(3000);return x.path`, { w }).catch(String)))
    const at = await until(() => movedNow(w), 420000); await sleep(8000); await say(`4 project added and opened, moved after ${at} ms`, tag, n); await q.shot(tag + '-four')
  },
  // 2: the user is there when the host connects, so a build that checks anyway waits and checks again every 5 minutes
  async idle(w, tag) {
    const E = { ...ON, ORCA_E2E_ORCAD_IDLE_TIMEOUT_MS: '90000' }; await step('start app', () => q.startApp(tag, E)); await step('settings', q.basics); log('user counted as present: ' + short(await presence(true))); let n = calls().length
    await step('add host', () => q.addHost('qarun'), 300); const at = await until(() => server() === 'no server', 1000000, 5000); await say(`2 until the idle stop, ${at} ms`, tag, n); if (at === null) return log('SETUP: the host did not stop for being idle, case not run')
    log('user counted as away: ' + short(await presence(false))); n = calls().length; const t0 = Date.now(); let last = '', back = 0; while (Date.now() - t0 < 720000) { const s = short([server(), await hosts()]); if (s !== last) { log(`left alone +${Math.round((Date.now() - t0) / 1000)} s ${s}`); if (last && /^\["\d/.test(s)) back++; last = s } await sleep(5000) }
    await say(`2 left alone for 12 minutes, server started again ${back} times`, tag, n)
  },
  // 3
  async drive(w, tag) {
    log('Z: ' + q.cmd('net use Z: \\\\wsl.localhost\\qarun /persistent:no')); log(q.letter('Z')); await step('start app', () => q.startApp(tag, OFF)); await step('settings', q.basics); log(q.wsl('-d', 'qarun', '-u', 'u', '--', 'bash', '-c', `mkdir -p ~/${w}/plain && echo x > ~/${w}/plain/x.txt && ls -A ~/${w}/plain`)); await step('add folder', () => q.addProject(`Z:\\home\\u\\${w}\\plain`, 'folder')); const had = await projects(); log('projects ' + short(had)); if (!Array.isArray(had) || !had.some(([p]) => /^z:[\\/]home/i.test(p))) return log('SETUP: the folder is not stored with its letter, case not run'); await step('quit', () => q.quitApp())
    await step('start, automatic moves on', () => q.startApp(tag, ON)); log('user away: ' + short(await presence(false))); const n = calls().length; await step('add host', () => q.addHost('qarun'), 300); const at = await until(() => movedNow(w, `/home/u/${w}/plain`), 480000); await sleep(8000); await say(`3 only project on Z:, moved after ${at} ms`, tag, n); await q.shot(tag + '-three')
  }
}
export async function run(name) {
  app(); asPrerelease(); const w = 'n' + Date.now().toString(36).slice(-4); log('wsl running before: ' + q.running())
  try { q.hold('qarun'); log(guest('qarun', 'guest-811.sh', w, 'unused' + w, '', '')); await cases[name](w, 'nm' + w) } catch (e) { log(`CASE ${name} THREW ${e.stack}`); log(calls().join('\n')); await q.shot('threw').catch(() => '') }
  try { log(await q.quitApp()) } catch {} if (name === 'drive') log('Z: ' + q.dropLetter('Z')); log('wsl running after: ' + q.running()); process.exit(0)
}
