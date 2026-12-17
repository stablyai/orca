export type DaemonExitRecord = {
  pid: number
  code: number | null
  signal: NodeJS.Signals | null
  atMs: number
}

const MAX_DAEMON_EXIT_RECORDS = 16
const recentDaemonExits = new Map<number, DaemonExitRecord>()
// An older exit (a planned restart, say) must not be blamed for a later, unrelated death.
const DAEMON_EXIT_RECORD_TTL_MS = 60_000

/**
 * The daemon can vanish without writing its own log (for example a native abort when fork or thread
 * creation fails at a process limit), so record how this process saw it end (#39166).
 */
type ExitEmitter = {
  on(event: 'exit', listener: (code: number | null, signal: NodeJS.Signals | null) => void): unknown
}

function pruneExpiredDaemonExits(nowMs: number): void {
  for (const [pid, record] of recentDaemonExits) {
    if (nowMs - record.atMs > DAEMON_EXIT_RECORD_TTL_MS) {
      recentDaemonExits.delete(pid)
    }
  }
}

export function watchLaunchedDaemonExit(child: ExitEmitter, pid: number): void {
  // Only drop an older record for the same reused PID so a replacement child becoming ready
  // cannot erase its predecessor's exit before deferred respawn diagnostics consume it.
  recentDaemonExits.delete(pid)
  let seen = false
  try {
    child.on('exit', (code: number | null, signal: NodeJS.Signals | null) => {
      if (seen) {
        return
      }
      seen = true
      const nowMs = Date.now()
      pruneExpiredDaemonExits(nowMs)
      const record: DaemonExitRecord = { pid, code, signal, atMs: nowMs }
      recentDaemonExits.delete(pid)
      recentDaemonExits.set(pid, record)
      while (recentDaemonExits.size > MAX_DAEMON_EXIT_RECORDS) {
        const oldestPid = recentDaemonExits.keys().next().value
        if (oldestPid === undefined) {
          break
        }
        recentDaemonExits.delete(oldestPid)
      }
      console.warn(`[daemon] Daemon process ${pid} exited: ${describeDaemonExit(record)}`)
    })
  } catch {
    // Diagnostics only: a launch must never fail because its exit could not be watched.
  }
}

/** Exit facts for the respawn log; null when this process did not launch the daemon that died. */
export function takeLastDaemonExit(
  nowMs = Date.now(),
  expectedPid?: number | null
): DaemonExitRecord | null {
  pruneExpiredDaemonExits(nowMs)
  // Explicit `null` means no verified PID was identified: never wildcard-consume another daemon's exit.
  if (expectedPid === null) {
    return null
  }
  if (typeof expectedPid === 'number') {
    const exit = recentDaemonExits.get(expectedPid) ?? null
    if (exit) {
      recentDaemonExits.delete(expectedPid)
    }
    return exit
  }
  let latest: DaemonExitRecord | null = null
  for (const record of recentDaemonExits.values()) {
    latest = record
  }
  if (latest) {
    recentDaemonExits.delete(latest.pid)
  }
  return latest
}

export function clearDaemonExitRecords(): void {
  recentDaemonExits.clear()
}

export function describeDaemonExit(exit: Pick<DaemonExitRecord, 'code' | 'signal'>): string {
  if (exit.signal) {
    return `signal ${exit.signal}`
  }
  return exit.code === null ? 'unknown status' : `code ${exit.code}`
}

/** Shared by every respawn path so the main log says why the old daemon ended, when it is known. */
export function daemonDiedRespawnMessage(nowMs = Date.now(), expectedPid?: number | null): string {
  const exit = takeLastDaemonExit(nowMs, expectedPid)
  // Unknown when another app session launched it, or when the socket closed before the exit event.
  return exit
    ? `[daemon] Daemon process died (pid ${exit.pid}, ${describeDaemonExit(exit)}) — respawning`
    : '[daemon] Daemon process died (exit status not observed) — respawning'
}
