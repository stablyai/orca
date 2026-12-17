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

export type DaemonExitClassification = 'abnormal' | 'clean' | 'unknown'

const MAX_DAEMON_EXIT_RECORDS = 16
const MAX_INCARNATION_EXIT_RECORDS = 64
const recentDaemonExits = new Map<number, DaemonExitRecord>()
// Bounded LRU per incarnation without the 60s diagnostic TTL so delayed retries still classify crashes accurately.
const incarnationExits = new Map<string, DaemonExitRecord>()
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

function incarnationExitKey(
  record: Pick<DaemonExitRecord, 'pid' | 'launchNonce' | 'startedAtMs'>
): string {
  if (record.launchNonce) {
    return `nonce:${record.launchNonce}`
  }
  if (record.startedAtMs != null) {
    return `pid:${record.pid}:${record.startedAtMs}`
  }
  return `pid:${record.pid}`
}

function pruneExpiredDaemonExits(nowMs: number): void {
  for (const [pid, record] of recentDaemonExits) {
    if (nowMs - record.atMs > DAEMON_EXIT_RECORD_TTL_MS) {
      recentDaemonExits.delete(pid)
    }
  }
}

function matchesExitIncarnation(record: DaemonExitRecord, expected: DaemonExitMatch): boolean {
  if (expected.pid !== null && record.pid !== expected.pid) {
    return false
  }
  if (
    expected.pid === null &&
    (!record.launchNonce || record.launchNonce !== expected.launchNonce)
  ) {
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

function touchIncarnationExit(key: string, record: DaemonExitRecord): void {
  incarnationExits.delete(key)
  incarnationExits.set(key, record)
}

function isPidOnlyMatch(expected: DaemonExitMatch): boolean {
  return !expected.launchNonce && expected.startedAtMs == null
}

function findIncarnationExit(
  expected: DaemonExitMatch,
  options?: { touch?: boolean }
): { key: string; record: DaemonExitRecord } | null {
  const hit = (key: string, record: DaemonExitRecord) => {
    if (options?.touch) {
      touchIncarnationExit(key, record)
    }
    return { key, record }
  }
  if (expected.launchNonce) {
    const key = `nonce:${expected.launchNonce}`
    const record = incarnationExits.get(key)
    if (record && matchesExitIncarnation(record, expected)) {
      return hit(key, record)
    }
  }
  if (expected.pid !== null && expected.startedAtMs != null) {
    const key = `pid:${expected.pid}:${expected.startedAtMs}`
    const record = incarnationExits.get(key)
    if (record && matchesExitIncarnation(record, expected)) {
      return hit(key, record)
    }
  }
  if (expected.pid !== null) {
    const key = `pid:${expected.pid}`
    const record = incarnationExits.get(key)
    if (record && matchesExitIncarnation(record, expected)) {
      return hit(key, record)
    }
  }
  let latestMatch: { key: string; record: DaemonExitRecord } | null = null
  for (const [key, record] of incarnationExits) {
    if (matchesExitIncarnation(record, expected)) {
      latestMatch = { key, record }
    }
  }
  return latestMatch ? hit(latestMatch.key, latestMatch.record) : null
}

function deleteExitRecordFromBoth(record: DaemonExitRecord, incarnationKey?: string): void {
  if (recentDaemonExits.get(record.pid) === record) {
    recentDaemonExits.delete(record.pid)
  }
  const key = incarnationKey ?? incarnationExitKey(record)
  if (incarnationExits.get(key) === record) {
    incarnationExits.delete(key)
  }
}

export function watchLaunchedDaemonExit(
  child: ExitEmitter,
  target: number | Pick<DaemonEndpointIdentity, 'pid' | 'launchNonce' | 'startedAtMs'>
): void {
  const pid = typeof target === 'number' ? target : target.pid
  const launchNonce = typeof target === 'number' ? null : target.launchNonce || null
  const startedAtMs = typeof target === 'number' ? null : target.startedAtMs
  // Only drop an older bare-PID record on PID reuse so predecessor incarnation records survive.
  recentDaemonExits.delete(pid)
  incarnationExits.delete(`pid:${pid}`)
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
      const incKey = incarnationExitKey(record)
      touchIncarnationExit(incKey, record)
      while (incarnationExits.size > MAX_INCARNATION_EXIT_RECORDS) {
        const oldestKey = incarnationExits.keys().next().value
        if (oldestKey === undefined) {
          break
        }
        incarnationExits.delete(oldestKey)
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
  if (typeof expected === 'number' || (typeof expected === 'object' && isPidOnlyMatch(expected))) {
    const pid = typeof expected === 'number' ? expected : expected.pid
    if (pid === null) {
      return null
    }
    const exit = recentDaemonExits.get(pid) ?? null
    if (exit) {
      deleteExitRecordFromBoth(exit)
    }
    return exit
  }
  if (typeof expected === 'object') {
    if (expected.pid === null && !expected.launchNonce) {
      return null
    }
    const found = findIncarnationExit(expected)
    if (!found) {
      return null
    }
    deleteExitRecordFromBoth(found.record, found.key)
    return found.record
  }
  let latest: DaemonExitRecord | null = null
  for (const record of recentDaemonExits.values()) {
    latest = record
  }
  if (latest) {
    deleteExitRecordFromBoth(latest)
  }
  return latest
}

export function clearDaemonExitRecords(): void {
  recentDaemonExits.clear()
  incarnationExits.clear()
}

function classifyExitRecord(record: DaemonExitRecord | undefined): DaemonExitClassification {
  if (!record) {
    return 'unknown'
  }
  if (record.signal !== null || (record.code !== null && record.code !== 0)) {
    return 'abnormal'
  }
  return record.code === 0 ? 'clean' : 'unknown'
}

/** Non-consuming exit classification: TTL-bound newest for PID-only queries, LRU per incarnation otherwise. */
export function getDaemonExitClassification(
  expected?: number | DaemonExitMatch | null,
  nowMs = Date.now()
): DaemonExitClassification {
  if (expected === null || expected === undefined) {
    return 'unknown'
  }
  const match: DaemonExitMatch = typeof expected === 'number' ? { pid: expected } : expected
  if (isPidOnlyMatch(match)) {
    if (match.pid === null) {
      return 'unknown'
    }
    pruneExpiredDaemonExits(nowMs)
    return classifyExitRecord(recentDaemonExits.get(match.pid))
  }
  if (match.pid === null && !match.launchNonce) {
    return 'unknown'
  }
  return classifyExitRecord(findIncarnationExit(match, { touch: true })?.record)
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
