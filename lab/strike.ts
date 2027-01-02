/* strike.ts EXE killed|frozen|crashed: a real Bun daemon that wrote its run file and never reports ready. What does the next start call it? */
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { setAppEnvironment } from '../src/shared/app-lifecycle/app-environment'
import { setBunDaemonFailureHandler } from '../src/main/bun-runtime/bun-aot-runtime-health'
import { launchDaemonChild } from '../src/main/daemon/launch/daemon-launched-child'
import { watchBunDaemonCrashes } from '../src/main/daemon/launch/bun-daemon-crash'
import { readSystemBootId } from '../src/main/system/system-boot'
import { readWindowsLogonId } from '../src/main/daemon/launch/bun-daemon-run-record'
const [, , exe, mode] = process.argv
const H = mkdtempSync(join(homedir(), 'st-')), dir = join(H, 'daemon'), win = process.platform === 'win32'
mkdirSync(dir, { mode: 0o700 }); writeFileSync(join(dir, 't'), 'tok', { mode: 0o600 })
process.env.ORCA_DAEMON_JIT_RUNTIME = exe
setAppEnvironment({ getPath: () => H, getAppPath: () => H, getVersion: () => '0', isPackaged: () => false, onWillQuit: () => {}, exit: () => {}, getAppMetrics: () => [] })
const runs = () => readdirSync(dir).filter((n) => /^bun-daemon-run-.*\.json$/.test(n))
let pid = 0
const look = setInterval(() => { const f = runs()[0]; if (!f || pid) return; try { pid = JSON.parse(readFileSync(join(dir, f), 'utf8')).pid } catch { return } setTimeout(() => { if (mode === 'frozen') process.kill(pid, 'SIGSTOP'); if (mode === 'crashed') process.kill(pid, 'SIGKILL') }, 1500) }, 50)
const c = new AbortController(); setTimeout(() => c.abort(), 1000)
const error = await launchDaemonChild({ entryPath: join(H, 'daemon-entry.js'), forkEntryPath: join(H, 'daemon-entry.js'), userDataPath: H, socketPath: win ? `\\\\.\\pipe\\st-${process.pid}` : join(dir, 's'), tokenPath: join(dir, 't'), pidPath: join(dir, 'p'), launchNonce: 'x', macosLoginSessionWatch: false, startupTimeoutMs: win ? 40000 : 8000 }, c.signal).then(() => 'started', (e) => { console.error(e); return String(e).split('\n')[0] })
clearInterval(look)
console.error(readdirSync(dir), 'boot', await readSystemBootId(), 'logon', await readWindowsLogonId().catch((e) => String(e)))
const left = runs().length, called: string[] = []
setBunDaemonFailureHandler(async (reason: string) => { called.push(reason); return { saved: true, isThisVersion: true } })
await (await watchBunDaemonCrashes(dir, false)).beforeSpawn(null)
console.log(`${process.platform} ${mode}: wrote a run file ${pid > 0}; launcher: ${error}; files left ${left}; next start calls it: ${called.join() || 'nothing'}`)
process.exit(pid > 0 && error !== 'started' ? 0 : 1)
// boot id stubbed on Windows by the workflow
