// #82735: the usage snapshot, read locally. This build writes it to a file in place of track(); it is no official build and has no telemetry key, so nothing can be sent
import * as q from './lib.mjs'
import { app } from './repoint.mjs'
import { existsSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
const { step, log, js, guest, sleep } = q, short = (x, n = 3000) => JSON.stringify(x)?.slice(0, n)
let k = 0
async function snapshot(t, tag) {
  for (const f of q.stateFiles(tag).filter((f) => f.endsWith('wsl-usage-telemetry.json'))) rmSync(f)
  const f = join(q.out, `snapshot-${++k}.json`); await step('start', () => q.startApp(tag, { ORCA_WSL_MOVE_AUTO: '0', QA_SNAPSHOT_FILE: f })); for (let i = 0; i < 90 && !existsSync(f); i++) await sleep(2000); await sleep(1500)
  if (!existsSync(f)) return log(`SETUP ${t}: no snapshot in 3 minutes`); const s = JSON.parse(readFileSync(f, 'utf8')); log(`RESULT ${t}: bridge_projects ${short(s.bridge_projects)}, bridge_projects_unknown_drive ${short(s.bridge_projects_unknown_drive)}, moved ${short(s.bridge_projects_moved)}; projects ${short(await js(`return g().repos.map(r=>[r.path,r.executionHostId||'local'])`))}`); log('whole snapshot ' + short(s))
}
export async function run() {
  app(); const w = 'u' + Date.now().toString(36).slice(-4), tag = 'us' + w; try {
    q.hold('qarun'); log(guest('qarun', 'guest-811.sh', w, 'unused' + w, '', '')); log('Z: ' + q.cmd('net use Z: \\\\wsl.localhost\\qarun /persistent:no')); log(q.letter('Z'))
    await snapshot('no project of the distro', tag); await step('settings', q.basics); log(q.wsl('-d', 'qarun', '-u', 'u', '--', 'bash', '-c', `mkdir -p ~/${w}/plain && echo x > ~/${w}/plain/x.txt && ls -A ~/${w}/plain`)); await step('add folder', () => q.addProject(`Z:\\home\\u\\${w}\\plain`, 'folder')); await sleep(5000); const had = await js(`return g().repos.map(r=>r.path)`); log('stored ' + short(had)); if (!had.some((p) => /^z:[\\/]home/i.test(p))) return log('SETUP: the folder is not stored with its letter, case not run'); await step('quit', () => q.quitApp())
    await snapshot('one project on Z:', tag); await step('add host', () => q.addHost('qarun'), 300); await step('quit', () => q.quitApp()); await snapshot('one project on Z:, WSL host added', tag); await step('quit', () => q.quitApp()); await snapshot('one project on Z:, again', tag)
  } catch (e) { log('CASE THREW ' + e.stack) } try { await q.quitApp() } catch {} log('Z: ' + q.dropLetter('Z')); process.exit(0)
}
