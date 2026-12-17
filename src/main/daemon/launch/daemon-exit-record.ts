import type { DaemonEndpointIdentity } from '../protocol/daemon-hello-protocol'

export type DaemonExitRecord = {
  pid: number
  code: number | null
  signal: NodeJS.Signals | null
  atMs: number
  launchNonce?: string | null
  startedAtMs?: number | null
}

export type DaemonExitMatch = {
  pid: number | null
  launchNonce?: string | null
  startedAtMs?: number | null
}

const MAX_DAEMON_EXIT_RECORDS = 16
const recentDaemonExits = new Map<number, DaemonExitRecord>()
// An older exit (a planned restart, say) must not be blamed for a later, unrelated death.
const DAEMON_EXIT_RECORD_TTL_MS = 60_000
const STARTED_AT_MATCH_TOLERANCE_MS = 5_000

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

function matchesExitIncarnation(record: DaemonExitRecord, expected: DaemonExitMatch): boolean {
  if (expected.pid === null || record.pid !== expected.pid) {
    return false
  }
  if (record.launchNonce && expected.launchNonce && record.launchNonce !== expected.launchNonce) {
    return false
  }
  if (expected.startedAtMs != null && record.atMs < expected.startedAtMs) {
    return false
  }
  if (
    record.startedAtMs != null &&
    expected.startedAtMs != null &&
    Math.abs(record.startedAtMs - expected.startedAtMs) > STARTED_AT_MATCH_TOLERANCE_MS
  ) {
    return false
  }
  return true
}

export function watchLaunchedDaemonExit(
  child: ExitEmitter,
  target: number | Pick<DaemonEndpointIdentity, 'pid' | 'launchNonce' | 'startedAtMs'>
): void {
  const pid = typeof target === 'number' ? target : target.pid
  const launchNonce = typeof target === 'number' ? null : target.launchNonce || null
  const startedAtMs = typeof target === 'number' ? null : target.startedAtMs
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
      const record: DaemonExitRecord = { pid, code, signal, atMs: nowMs, launchNonce, startedAtMs }
      recentDaemonExits.delete(pid)
      recentDaemonExits.set(pid, record)
      while (recentDaemonExits.size > MAX_DAEMON_EXIT_RECORDS) {
        const oldestPid = recentDaemonExits.keys().next().value
        if (oldestPid === undefined) {
          break
        }
        recentDaemonExits.delete(oldestPid)
      }
      try {
        console.warn(`[daemon] Daemon process ${pid} exited: ${describeDaemonExit(record)}`)
      } catch {
        // Broken stderr must never turn an async child exit diagnostic into an uncaught exception.
      }
    })
  } catch {
    // Diagnostics only: a launch must never fail because its exit could not be watched.
  }
}

/** Exit facts for the respawn log; null when this process did not launch the daemon that died. */
export function takeLastDaemonExit(
  nowMs = Date.now(),
  expected?: number | DaemonExitMatch | null
): DaemonExitRecord | null {
  pruneExpiredDaemonExits(nowMs)
  // Explicit `null` means no verified PID was identified: never wildcard-consume another daemon's exit.
  if (expected === null) {
    return null
  }
  if (typeof expected === 'number') {
    const exit = recentDaemonExits.get(expected) ?? null
    if (exit) {
      recentDaemonExits.delete(expected)
    }
    return exit
  }
  if (typeof expected === 'object') {
    if (expected.pid === null) {
      return null
    }
    const exit = recentDaemonExits.get(expected.pid) ?? null
    if (!exit || !matchesExitIncarnation(exit, expected)) {
      return null
    }
    recentDaemonExits.delete(expected.pid)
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

/** Non-consuming check for whether a specific incarnation has a recorded abnormal exit (signal or non-zero code). */
export function hasAbnormalDaemonExit(
  nowMs = Date.now(),
  expected?: number | DaemonExitMatch | null
): boolean {
  pruneExpiredDaemonExits(nowMs)
  if (expected === null || expected === undefined) {
    return false
  }
  const pid = typeof expected === 'number' ? expected : expected.pid
  if (pid === null) {
    return false
  }
  const exit = recentDaemonExits.get(pid)
  if (!exit) {
    return false
  }
  if (typeof expected === 'object' && !matchesExitIncarnation(exit, expected)) {
    return false
  }
  return exit.signal !== null || (exit.code !== null && exit.code !== 0)
}

export function describeDaemonExit(exit: Pick<DaemonExitRecord, 'code' | 'signal'>): string {
  if (exit.signal) {
    return `signal ${exit.signal}`
  }
  return exit.code === null ? 'unknown status' : `code ${exit.code}`
}

/** Shared by every respawn path so the main log says why the old daemon ended, when it is known. */
export function daemonDiedRespawnMessage(
  nowMs = Date.now(),
  expected?: number | DaemonExitMatch | null
): string {
  const exit = takeLastDaemonExit(nowMs, expected)
  // Unknown when another app session launched it, or when the socket closed before the exit event.
  return exit
    ? `[daemon] Daemon process died (pid ${exit.pid}, ${describeDaemonExit(exit)}) — respawning`
    : '[daemon] Daemon process died (exit status not observed) — respawning'
}
