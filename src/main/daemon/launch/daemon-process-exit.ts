import { stat } from 'node:fs'

const STALLED_POOL_EXIT_MS = 2_000

let probedAtMs: number | null = null
// Only macOS stalls this way. Elsewhere a dying daemon can take a reused terminal host with it: a Windows
// kill-on-close job, or the Linux scope's death watch.
let poolAnswered = process.platform !== 'darwin'
let onPoolAnswer: (() => void) | null = null

/** `process.exit` joins libuv's workers, so a stalled pool (#68389) would keep the daemon alive forever. */
export function probeWorkerPoolForExit(): void {
  if (poolAnswered || probedAtMs !== null) {
    return
  }
  probedAtMs = performance.now()
  stat(process.execPath, () => {
    poolAnswered = true
    onPoolAnswer?.()
  })
}

let handovers = 0

/**
 * Terminals moving between daemons can still be recorded under this one, and its scope's death watch
 * stops them when it dies, so it never kills itself then. Returns the release.
 */
export function holdSelfKillForHandover(): () => void {
  handovers += 1
  return () => void (handovers -= 1)
}

/** Exits in this tick; a pool that never answered cannot be joined, so the process kills itself. */
export function exitDaemonProcessNow(code: number): void {
  if (!poolAnswered && handovers === 0) {
    // Registered last, so the log flush and other exit listeners still run.
    process.once('exit', () => process.kill(process.pid, 'SIGKILL'))
  }
  process.exit(code)
}

export function exitDaemonProcess(code: number): void {
  if (poolAnswered || handovers > 0) {
    exitDaemonProcessNow(code)
    return
  }
  probeWorkerPoolForExit()
  onPoolAnswer = () => exitDaemonProcessNow(code)
  const waitedMs = performance.now() - (probedAtMs ?? 0)
  // Timers run before finished I/O after a freeze; let an answer that is already in be read first.
  setTimeout(
    () => setImmediate(() => exitDaemonProcessNow(code)),
    Math.max(0, STALLED_POOL_EXIT_MS - waitedMs)
  )
}
