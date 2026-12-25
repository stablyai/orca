// #82811: 30 s after a WSL host connects Orca notes whether the distro still holds an old Codex sign-in. No account and no Codex: an empty placeholder file stands in for the sign-in
import * as q from './lib.mjs'
import { app } from './repoint.mjs'
import { readFileSync } from 'node:fs'
const { step, log, sleep } = q, OFF = { ORCA_WSL_MOVE_AUTO: '0' }, short = (x) => JSON.stringify(x)?.slice(0, 600)
const id = () => q.ps(`Get-ChildItem HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Lxss | ? { $_.GetValue('DistributionName') -eq 'qarun' } | % { $_.PSChildName.Trim('{}') }`).toLowerCase()
const file = (tag) => q.stateFiles(tag).filter((f) => /wsl-codex-auth-free-distros\.json$/.test(f)).map((f) => readFileSync(f, 'utf8'))
const D = '~/.local/share/orca/codex-runtime-home/home', u = (s) => q.wsl('-d', 'qarun', '-u', 'u', '--', 'bash', '-c', s)
const placeholder = () => u(`cd ${D} 2>/dev/null && stat -c '%n %s bytes inode %i mtime %Y' auth.json; ls -A ${D} 2>&1; ls -A ~/.local/share/orca/codex-runtime-home 2>&1`)
const ready = async () => { let s; for (let i = 0; i < 15; i++) { s = await q.js(`return (await window.api.runtimeEnvironments.wslHosts.getStatuses()).map(x=>[x.distro,x.state])`).catch(String); if (/ready/.test(short(s))) return s; await sleep(1000) } return s }
const connect = async () => { let s = await ready(); if (!/ready/.test(short(s))) { log(`not connected by itself ${short(s)}, connect asked by hand`); await q.addHost('qarun'); s = await ready() } log(`host ${short(s)}`); return /ready/.test(short(s)) }
export async function run() {
  app(); const tag = 'ca' + Date.now().toString(36).slice(-4); try {
    q.hold('qarun'); const ID = id(), has = () => file(tag).some((t) => t.toLowerCase().includes(ID)); log(`registration id ${ID}`); if (!/^[0-9a-f-]{36}$/.test(ID)) return log('SETUP: no registration id, nothing run'); log('old home before: ' + placeholder())
    const again = async (t) => { await step('quit', () => q.quitApp()); await q.killApp().catch(() => ''); await sleep(2000); await step(`start, ${t}`, () => q.startApp(tag, OFF)) }
    await step('start app', () => q.startApp(tag, OFF)); await step('settings', q.basics); await step('add host', () => q.addHost('qarun'), 300); if (!await connect()) return log('SETUP: the host does not connect'); log(`at once ${short(file(tag))}`); await sleep(45000); log(`RESULT 1 connected 45 s: id listed ${has()} | ${short(file(tag))}`); if (!has()) log('SETUP: cases 2 and 4 prove less, the id was never there')
    log('placeholder made ' + u(`mkdir -p ${D} && : > ${D}/auth.json`)); const a = placeholder(); log(a); await again('placeholder in the old home'); if (!await connect()) return log('SETUP: the host does not connect'); await sleep(45000); const b = placeholder(); log(`RESULT 2 placeholder there, 45 s: id listed ${has()} | ${short(file(tag))}; placeholder untouched ${a === b} | ${b}`)
    await step('quit', () => q.quitApp()); await q.killApp().catch(() => ''); log('placeholder removed ' + u(`rm ${D}/auth.json`)); await step('start, placeholder gone', () => q.startApp(tag, OFF)); if (!await connect()) return log('SETUP: the host does not connect')
    const t = Date.now(); log('terminate ' + q.wsl('--terminate', 'qarun')); const seen = []; while (Date.now() - t < 120000) { const r = q.running() || 'none'; if (seen.at(-1)?.[1] !== r) seen.push([Math.round((Date.now() - t) / 1000), r]); await sleep(1000) }
    log(`RESULT 3 distro stopped right after connecting, watched 120 s: running [seconds, distros] ${short(seen)}; id listed ${has()} | ${short(file(tag))}; host ${short(await q.js(`return (await window.api.runtimeEnvironments.wslHosts.getStatuses()).map(x=>[x.distro,x.state])`).catch(String))}`)
    q.hold('qarun'); await again('placeholder gone, distro running'); if (!await connect()) return log('SETUP: the host does not connect'); await sleep(45000); log(`RESULT 4 placeholder gone, 45 s: id listed ${has()} | ${short(file(tag))}`)
  } catch (e) { log('CASE THREW ' + e.stack) } finally { try { await q.killApp() } catch {} process.exit(0) }
}
