import {
  readWindowsProcessCreationTime,
  readWindowsProcessIdentityTableFresh,
  type WindowsProcessIdentityRow
} from '../../../windows/windows-process-table'
import { processIsGone } from './windows-pid-signal-admission'

// Date.now() and kernel creation times tick separately (~16 ms on Windows), so a child started just before ESRCH could read later.
const ESRCH_CLOCK_SLACK_MS = 1_000

/** Each call is true once the root is gone (ESRCH, or a different creation time at its pid) with none of its children left. */
export function abandonedRootEndCheck(
  pid: number,
  boundCreationTimeMs: number | null | undefined
): () => Promise<boolean> {
  if (typeof boundCreationTimeMs !== 'number') {
    // Nothing tells the root's children from a later occupant's, so ESRCH alone ends the wait.
    return async () => processIsGone(pid)
  }
  // The earliest proof of the root's end; none of its children started later.
  let rootEndedByMs = Number.POSITIVE_INFINITY
  return async () => {
    // One process opened per check; the whole table is read only once the root is gone or another instance holds the pid.
    const endedByMs = processIsGone(pid)
      ? Date.now() + ESRCH_CLOCK_SLACK_MS
      : readWindowsProcessCreationTime(pid)
    if (endedByMs !== null && endedByMs !== boundCreationTimeMs) {
      rootEndedByMs = Math.min(rootEndedByMs, endedByMs)
    }
    if (rootEndedByMs === Number.POSITIVE_INFINITY) {
      return false
    }
    // Scanned only now: a dead root starts no children, so a scan begun after its end lists every survivor.
    let rows: WindowsProcessIdentityRow[]
    try {
      rows = await readWindowsProcessIdentityTableFresh()
    } catch {
      return false
    }
    // Orphans keep the dead root's pid as ppid; only dated ones started while the root held it are its own, and a listed root contradicts its end.
    const clockStepped = rootEndedByMs < boundCreationTimeMs
    return !rows.some(
      (row) =>
        (row.pid === pid && row.creationTimeMs === boundCreationTimeMs) ||
        (row.ppid === pid &&
          row.creationTimeMs !== undefined &&
          (clockStepped ||
            (row.creationTimeMs >= boundCreationTimeMs && row.creationTimeMs <= rootEndedByMs)))
    )
  }
}
