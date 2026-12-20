import type { ChildProcess } from 'node:child_process'
import {
  readWindowsProcessCreationTime,
  readWindowsProcessIdentityTableFresh,
  type WindowsProcessIdentityRow
} from '../../../windows/windows-process-table'
import { processIsGone, readBoundCreationTime } from './windows-pid-signal-admission'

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

const ABANDONED_ROOT_FIRST_CHECK_MS = 1_000
const ABANDONED_ROOT_MAX_CHECK_MS = 30_000

/** Without a proven tree kill, the root's own end stands in for the close a dead worker can't deliver,
 * including a refused kill of its reused pid. */
export function reportWhenAbandonedRootEnds(
  child: Pick<ChildProcess, 'pid'>,
  proven: Promise<boolean>,
  onTerminated: () => void
): void {
  const pid = child.pid
  // Bound at spawn only: after worker loss the pid may already name another process.
  const creationTimeMs = readBoundCreationTime(child)
  const rootEnded = pid ? abandonedRootEndCheck(pid, creationTimeMs) : async () => true
  void proven.then(async (ended) => {
    if (ended || (await rootEnded())) {
      onTerminated()
      return
    }
    // Backs off: a root that outlives the first checks costs little while it lasts.
    const checkAfter = (delayMs: number): void => {
      setTimeout(() => {
        void rootEnded().then((gone) => {
          if (gone) {
            onTerminated()
          } else {
            checkAfter(Math.min(delayMs * 2, ABANDONED_ROOT_MAX_CHECK_MS))
          }
        })
      }, delayMs).unref?.()
    }
    checkAfter(ABANDONED_ROOT_FIRST_CHECK_MS)
  })
}
