import {
  readWindowsProcessCreationTime,
  readWindowsProcessIdentityTableFresh,
  type WindowsProcessIdentityRow
} from '../../../windows/windows-process-table'
import { processIsGone } from './windows-pid-signal-admission'

/** True once an abandoned root is gone: ESRCH, or another process instance holding its pid with none of the root's children left.
 * Creation times never change, so a different one at the pid proves the bound root ended; an unreadable one proves nothing. */
export async function abandonedRootHasEnded(
  pid: number,
  boundCreationTimeMs: number | null | undefined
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
  const clockStepped = replacedAtMs < boundCreationTimeMs
  return !rows.some(
    (row) =>
      (row.pid === pid && row.creationTimeMs === boundCreationTimeMs) ||
      (row.ppid === pid &&
        (row.creationTimeMs === undefined ||
          clockStepped ||
          (row.creationTimeMs >= boundCreationTimeMs && row.creationTimeMs <= replacedAtMs)))
  )
}
