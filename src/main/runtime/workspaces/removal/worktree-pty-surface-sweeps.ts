/** Sweep provider sessions and local registry independently of the teardown entrypoint to avoid a dependency cycle. */

import type { LocalPtyLifecycleProvider } from '../../../providers/pty/local-lifecycle-provider'
import { listRegisteredPtys } from '../../../memory/pty-registry'
import { physicalWorkspaceOf } from '../../../../shared/workspace/identity/person-workspace-key'
import { worktreePtyOwnership } from '../../../providers/pty/worktree-ownership'
import { mapWithConcurrency } from '../../../../shared/concurrency/map-with-concurrency'
import { teardownRpcDeadline } from './worktree-teardown-deadline'

// Bound provider/RPC fanout while allowing normal shutdown requests to coalesce into one process scan.
const WORKTREE_TEARDOWN_CONCURRENCY = 32

export async function sweepProviderByPrefix(
  worktreeId: string,
  provider: LocalPtyLifecycleProvider,
  deadline: number,
  stopPty: (
    ptyId: string,
    stop: () => Promise<boolean>
  ) => Promise<{ stopped: boolean; owner: boolean }>,
  onPtyStopped?: (ptyId: string) => void,
  failClosed = false
): Promise<number> {
  const owners = provider.inventoryOwners?.()
  if (owners) {
    // Start each owner's stop sweep independently; a slow or failed Rex census
    // must not prevent standard-owned stops (or vice versa).
    const results = await Promise.allSettled(
      owners.map((owner) =>
        sweepProviderByPrefix(worktreeId, owner, deadline, stopPty, onPtyStopped, failClosed)
      )
    )
    let total = 0
    for (const result of results) {
      if (result.status === 'fulfilled') {
        total += result.value
      } else if (failClosed) {
        throw result.reason
      }
    }
    return total
  }
  const rpcDeadline = teardownRpcDeadline(deadline)
  const sessions = failClosed
    ? await provider.listProcesses({ deadlineMs: rpcDeadline, worktreeId })
    : await provider.listProcesses({ deadlineMs: rpcDeadline, worktreeId }).catch(() => [])
  const ownedSessions = sessions.filter(worktreePtyOwnership(worktreeId))
  // Concurrent starts coalesce shutdown process scans; the bound prevents unbounded fanout.
  const stopped = await mapWithConcurrency(
    ownedSessions,
    WORKTREE_TEARDOWN_CONCURRENCY,
    async (session) => {
      if (Date.now() >= deadline) {
        return 0
      }
      const stopResult = await stopPty(session.id, async () => {
        if (Date.now() >= deadline) {
          return false
        }
        try {
          await provider.shutdown(session.id, { immediate: true, deadlineMs: rpcDeadline })
          return Date.now() < deadline
        } catch {
          return false
        }
      })
      if (stopResult.owner && Date.now() < deadline) {
        clearStoppedPtyState(session.id, onPtyStopped)
        return 1
      }
      return 0
    }
  )
  return stopped.reduce<number>((count, value) => count + value, 0)
}

export async function sweepRegistryForWorktree(
  worktreeId: string,
  localProvider: LocalPtyLifecycleProvider,
  deadline: number,
  stopPty: (
    ptyId: string,
    stop: () => Promise<boolean>
  ) => Promise<{ stopped: boolean; owner: boolean }>,
  onPtyStopped?: (ptyId: string) => void
): Promise<number> {
  const rpcDeadline = teardownRpcDeadline(deadline)
  // A teammate's own terminals run in the Home too, and go with it.
  const entries = listRegisteredPtys().filter(
    (r) => r.worktreeId !== null && physicalWorkspaceOf(r.worktreeId) === worktreeId
  )
  const stopped = await mapWithConcurrency(
    entries,
    WORKTREE_TEARDOWN_CONCURRENCY,
    async (entry) => {
      if (Date.now() >= deadline) {
        return 0
      }
      const stopResult = await stopPty(entry.ptyId, async () => {
        if (Date.now() >= deadline) {
          return false
        }
        try {
          await localProvider.shutdown(entry.ptyId, { immediate: true, deadlineMs: rpcDeadline })
          return Date.now() < deadline
        } catch {
          return false
        }
      })
      if (stopResult.owner && Date.now() < deadline) {
        clearStoppedPtyState(entry.ptyId, onPtyStopped)
        return 1
      }
      return 0
    }
  )
  return stopped.reduce<number>((count, value) => count + value, 0)
}

export function clearStoppedPtyState(ptyId: string, onPtyStopped?: (ptyId: string) => void): void {
  try {
    // Daemon shutdown may omit local pty:exit; removal must still drop memory rows.
    onPtyStopped?.(ptyId)
  } catch {
    /* cleanup is best-effort and must not block git-level removal */
  }
}
