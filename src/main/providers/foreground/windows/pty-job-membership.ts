import type { IPty } from 'node-pty'
import {
  isPtyJobOwnershipAvailable,
  listPtyJobProcessIds,
  listPtyJobProcessIdsAsync,
  ptyShellProcessId
} from '../../../windows/windows-pty-job'

function normalizeJobMembership(
  proc: IPty,
  pids: readonly number[] | null
): ReadonlySet<number> | null {
  if (!pids) {
    return null
  }
  const membership = new Set(pids.filter((pid) => Number.isSafeInteger(pid) && pid > 0))
  // A size-one set lacking the shell proves a surviving child, never shell-alone state.
  const shellPid = ptyShellProcessId(proc)
  if (shellPid === undefined || !membership.has(proc.pid) || !membership.has(shellPid)) {
    return null
  }
  if (shellPid !== proc.pid) {
    membership.delete(proc.pid)
  }
  return membership
}

/** Read job membership without console-helper forks (#10857); null is unverifiable, never exit proof.
 * Complete membership proves known-anchor liveness/exit and shell-alone state. Unanchored extra members
 * may be detached leftovers, so callers must age-bound that evidence rather than claim agent liveness. */
export function readWindowsPtyJobProcessIds(
  proc: IPty,
  listJobProcessIds: (proc: IPty) => readonly number[] | null = listPtyJobProcessIds
): ReadonlySet<number> | null {
  return normalizeJobMembership(proc, listJobProcessIds(proc))
}

/** Live async job membership read for out-of-process PTY hosts (and sync fallback for node-pty). */
export async function readWindowsPtyJobProcessIdsAsync(
  proc: IPty
): Promise<ReadonlySet<number> | null> {
  return normalizeJobMembership(proc, await listPtyJobProcessIdsAsync(proc))
}

/** Missing native exports are unsupported, distinct from an attempted but unavailable read. */
export function isWindowsPtyJobReadable(): boolean {
  return isPtyJobOwnershipAvailable()
}
