// Hangs like Orca's server: the event loop runs, startup never finishes. The timers are the server's own code.
// Usage: <runtime> idle-server.cjs <lock|watchdog|blocked> <data dir>
import { appendFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { acquireOrcadInstanceLock } from '@repo/src/main/orcad/instance-lock/orcad-instance-lock'
import { startOrcadEventLoopWatchdog } from '@repo/src/main/orcad/diagnostics/orcad-event-loop-watchdog'

const [mode, dataDir] = process.argv.slice(2)
if (!dataDir || !['lock', 'watchdog', 'blocked'].includes(mode ?? '')) {
  throw new Error('usage: idle-server.cjs <lock|watchdog|blocked> <data dir>')
}
mkdirSync(dataDir, { recursive: true })
acquireOrcadInstanceLock(dataDir)
if (mode !== 'lock') {
  startOrcadEventLoopWatchdog({ supervised: false })
}
appendFileSync(join(dataDir, 'started'), `${process.pid}\n`)
// The heartbeat is unref'd: something else must keep the process alive, as a pending start does.
setInterval(() => {}, 2 ** 30)
if (mode === 'blocked') {
  setTimeout(() => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0), 5_000)
}
