import {
  readWindowsProcessCreationTime,
  readWindowsProcessIdentityTableFresh,
  type WindowsProcessIdentityRow
} from '../../../windows/windows-process-table'
import { wallClockLeadMs } from '../../../worker-thread-child-process/worker-thread-child-process'
import { processIsGone } from './windows-pid-signal-admission'

// Wall clock losing more than this on monotonic time was set back; less is slewing or timer resolution.
const CLOCK_SET_BACK_TOLERANCE_MS = 1_000

/** True once an abandoned root is gone: ESRCH, or another process instance holding its pid with none of the root's children left.
 * Creation times never change, so a different one at the pid proves the bound root ended; an unreadable one proves nothing. */
export async function abandonedRootHasEnded(
  pid: number,
  boundCreationTimeMs: number | null | undefined,
  wallClockLeadAtSpawnMs: number | undefined
): Promise<boolean> {
  if (processIsGone(pid)) {
    return true
  }
  if (typeof boundCreationTimeMs !== 'number') {
    return false
  }
  // One process opened per check; the whole table is read only once another instance holds the pid.
  const replacedAtMs = readWindowsProcessCreationTime(pid)
  if (replacedAtMs === null || replacedAtMs === boundCreationTimeMs) {
    return false
  }
  // Scanned only now: a dead root starts no children, so a scan begun after its replacement lists every survivor.
  let rows: WindowsProcessIdentityRow[]
  try {
    rows = await readWindowsProcessIdentityTableFresh()
  } catch {
    return false
  }
  // Children keep the dead root's pid as ppid (Git's real git.exe under its cmd shim may still be writing);
  // only those started while the bound root held the pid are its own. Undated, same-millisecond and post-clock-step ones may be.
  // A scan still listing the bound root contradicts the replacement, so it proves nothing either.
  // A clock set back since spawn can date the root's child before it or after its replacement, so then any child counts.
  const clockStepped =
    replacedAtMs < boundCreationTimeMs ||
    wallClockLeadAtSpawnMs === undefined ||
    wallClockLeadMs() < wallClockLeadAtSpawnMs - CLOCK_SET_BACK_TOLERANCE_MS
  return !rows.some(
    (row) =>
      (row.pid === pid && row.creationTimeMs === boundCreationTimeMs) ||
      (row.ppid === pid &&
        (row.creationTimeMs === undefined ||
          clockStepped ||
          (row.creationTimeMs >= boundCreationTimeMs && row.creationTimeMs <= replacedAtMs)))
  )
}
