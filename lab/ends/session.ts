import { mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { createOutOfProcessLauncher } from '@W/src/main/daemon/launch/daemon-out-of-process-launcher'
import { getDaemonRuntimeDir } from '@W/src/main/daemon/launch/daemon-launch-paths'
import { getDaemonPidPath, getDaemonSocketPath, getDaemonTokenPath } from '@W/src/main/daemon/launch/daemon-spawner'
import { cleanupDaemonForProtocol } from '@W/src/main/daemon/launch/daemon-protocol-cleanup'
import { PROTOCOL_VERSION } from '@W/src/main/daemon/protocol/daemon-protocol-version'
import { setBunAotRuntimeHealthSink, setBunDaemonFailureHandler } from '@W/src/main/bun-runtime/bun-aot-runtime-health'
import { setAppEnvironment } from '@W/src/shared/app-lifecycle/app-environment'
const [userData, version = '2.0.0', timeout = '0', stay = '0'] = process.argv.slice(2)
const rows: unknown[] = [], off: unknown[] = []
mkdirSync(userData, { recursive: true })
Object.assign(process, { type: 'browser', resourcesPath: join(import.meta.dirname, 'none') })
setAppEnvironment({ getPath: (n: string) => (n === 'userData' ? userData : homedir()), getVersion: () => version, isPackaged: () => false, getAppPath: () => join(import.meta.dirname, 'app') } as never)
setBunAotRuntimeHealthSink({ isEnabled: () => true, track: (p) => (rows.push(p), true) })
setBunDaemonFailureHandler(async (reason, by) => (off.push([reason, by]), { saved: true, isThisVersion: by === version }))
const dir = getDaemonRuntimeDir(), log = console.warn, said: string[] = []
console.warn = (...a) => void said.push(a.join(' ').slice(0, 200)); console.log = console.warn
const launch = createOutOfProcessLauncher(dir, { startupTimeoutMs: Number(timeout) || undefined })
if (stay === 'stop') { const r = await cleanupDaemonForProtocol(dir, PROTOCOL_VERSION); await new Promise((r) => setTimeout(r, 1500)); process.stdout.write(JSON.stringify({ stop: r, files: readdirSync(dir).filter((f) => /daemon-run/.test(f)) }) + '\n'); process.exit(0) }
if (stay === 'paths') { process.stdout.write(JSON.stringify({ dir, socket: getDaemonSocketPath(dir), token: getDaemonTokenPath(dir), pid: getDaemonPidPath(dir) }) + '\n'); process.exit(0) }
const go = async () => { const t = performance.now(); try { const h = await launch({ socketPath: getDaemonSocketPath(dir), tokenPath: getDaemonTokenPath(dir), pidPath: getDaemonPidPath(dir) }); return { ms: Math.round(performance.now() - t), pid: h.observedIdentity?.pid } } catch (e) { return { ms: Math.round(performance.now() - t), error: String(e).slice(0, 160) } } }
const first = await go()
let second
if (stay === 'crash') { process.kill(first.pid!, 'SIGKILL'); await new Promise((r) => setTimeout(r, 1500)); second = await go() }
await new Promise((r) => setTimeout(r, 300))
process.stdout.write(JSON.stringify({ first, second, rows, off, files: readdirSync(dir).filter((f) => /daemon-run/.test(f)), said: said.filter((s) => /crash/.test(s)) }) + '\n')
process.exit(0)
