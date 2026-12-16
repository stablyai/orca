/** Sweep provider sessions and local registry independently of the teardown entrypoint to avoid a dependency cycle. */

import type { IPtyProvider } from '../../../providers/pty/provider-contract'
import type { PtyProcessInfo } from '../../../providers/pty/process-info'
import { listRegisteredPtys } from '../../../memory/pty-registry'
import { physicalWorkspaceOf } from '#shared/workspace/identity/person-workspace-key'
import { worktreePtyOwnership } from '../../../providers/pty/worktree-ownership'
import { mapWithConcurrency } from '#shared/concurrency/map-with-concurrency'
import { worktreePtyBelongsToHost } from './worktree-pty-host-fence'
import { settleBeforeDeadline } from './settle-before-deadline'
import { toPtySweepRefusal } from './unstopped-pty-verification'
import { teardownRpcDeadline } from './worktree-teardown-deadline'

// Bound provider/RPC fanout while allowing normal shutdown requests to coalesce into one process scan.
const WORKTREE_TEARDOWN_CONCURRENCY = 32

// A loaded host can take longer than the whole sweep budget just to list its sessions (#23888).
const WORKTREE_INVENTORY_BUDGET_MS = 30_000

/** Lists on its own budget for a removal that a failed list refuses. */
export async function listWorktreeSessionsBeforeStops(
  worktreeId: string,
  provider: IPtyProvider,
  deadlineError: Error
): Promise<PtyProcessInfo[]> {
  const deadline = Date.now() + WORKTREE_INVENTORY_BUDGET_MS
  try {
    return await settleBeforeDeadline(
      () => provider.listProcesses({ deadlineMs: teardownRpcDeadline(deadline), worktreeId }),
      [],
      deadline,
      deadlineError
    )
  } catch (error) {
    throw toPtySweepRefusal(worktreeId, error)
  }
}

export async function sweepProviderByPrefix(
  worktreeId: string,
  provider: IPtyProvider,
  deadline: number,
  stopPty: (
    ptyId: string,
    stop: () => Promise<boolean>
  ) => Promise<{ stopped: boolean; owner: boolean }>,
  onPtyStopped?: (ptyId: string) => void,
  failClosed = false,
  inventory?: PtyProcessInfo[]
): Promise<number> {
  const rpcDeadline = teardownRpcDeadline(deadline)
  const sessions =
    inventory ??
    (failClosed
      ? await provider.listProcesses({ deadlineMs: rpcDeadline, worktreeId })
      : await provider.listProcesses({ deadlineMs: rpcDeadline, worktreeId }).catch(() => []))
  const ownedSessions = sessions.filter(worktreePtyOwnership(worktreeId))
  // Concurrent starts coalesce shutdown process scans; the bound prevents unbounded fanout.
  const stopped = await mapWithConcurrency(
    ownedSessions,
    WORKTREE_TEARDOWN_CONCURRENCY,
    async (session) => {
      if (Date.now() >= deadline) {
        // Record queued sessions as unstopped so strict removal refuses to prune them.
        await stopPty(session.id, async () => false)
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
  localProvider: IPtyProvider,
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
    (r) =>
      r.worktreeId !== null &&
      physicalWorkspaceOf(r.worktreeId) === worktreeId &&
      worktreePtyBelongsToHost(r.ptyId, null, { resolvedConnectionId: null })
  )
  const stopped = await mapWithConcurrency(
    entries,
    WORKTREE_TEARDOWN_CONCURRENCY,
    async (entry) => {
      if (Date.now() >= deadline) {
        // Record the skipped session as unstopped so the strict verdict still checks it.
        await stopPty(entry.ptyId, async () => false)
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
