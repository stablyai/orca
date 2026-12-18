import { isTabOwnedByThisWindow } from '../ownership/window-ownership-client'
import { worktreeOwnerHostIds } from '../ownership/workspace-catalog-owner-index'
import { getDeleteStateForWorktreeHost } from '@/components/sidebar/workspace-actions/deletion/worktree-delete-state-host-match'
import type { AppState } from '@/store/types'
import { selectWorkspaceByHostTarget } from '@/store/workspaces/selection/workspace-host-target'
import { isFloatingWorkspaceId } from '../../../../../shared/workspace/identity/floating-workspace-worktree'
import { hostWorktreeTarget } from '../../../../../shared/worktree/host-qualified-identity'
import { isWorktreeRetiredByRemoval } from '../../../../../shared/worktree/removal/removal-visibility'
import type { Worktree } from '../../../../../shared/worktree/types'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'

export function canActivateWorktree(
  state: Partial<Pick<AppState, 'deleteStateByWorktreeId'>>,
  row: Pick<
    Worktree,
    'id' | 'hostId' | 'runtimeOwnerEnvironmentId' | 'removing' | 'removalRecorded'
  >
): boolean {
  if (isWorktreeRetiredByRemoval(row)) {
    return false
  }
  const deletions = state.deleteStateByWorktreeId
  if (!deletions) {
    return true
  }
  if (row.hostId && !row.runtimeOwnerEnvironmentId) {
    return !getDeleteStateForWorktreeHost(row, deletions)?.isDeleting
  }
  // Cleanup may queue a paired SSH checkout under the runtime that owns it.
  return !worktreeOwnerHostIds(row).some(
    (hostId) => getDeleteStateForWorktreeHost({ id: row.id, hostId }, deletions)?.isDeleting
  )
}

// Pin the destination's host when the user acts. Recheck the live catalog on commit and recovery.
export function workspaceNavigationTarget(
  get: () => AppState,
  worktreeId: string,
  executionHostId: ExecutionHostId = get().getKnownWorktreeById(worktreeId)?.hostId ?? 'local'
) {
  const target = hostWorktreeTarget({ id: worktreeId, hostId: executionHostId })
  return {
    worktreeId,
    executionHostId,
    isLive: () => {
      const state = get()
      const row = selectWorkspaceByHostTarget(state, target)
      return !!row && canActivateWorktree(state, row)
    }
  }
}

function implicitRevealHost(state: AppState, worktreeId: string): ExecutionHostId {
  const row = state.getKnownWorktreeById(worktreeId)
  if (!row?.runtimeOwnerEnvironmentId) {
    return row?.hostId ?? 'local'
  }
  // Detected-only paired rows can be indexed solely under their runtime.
  const aliases = worktreeOwnerHostIds(row)
  return aliases.find((host) => state.getKnownWorktreeById(worktreeId, host) === row) ?? aliases[0]
}

// IPC reveals can also address detected checkouts, teammate views and the floating panel.
export function workspaceRevealTarget(
  get: () => AppState,
  { worktreeId, executionHostId }: { worktreeId: string; executionHostId?: ExecutionHostId | null },
  signal?: AbortSignal
) {
  const host = executionHostId ?? implicitRevealHost(get(), worktreeId)
  return {
    executionHostId: host,
    isLive: (tabId?: string) => {
      if (signal?.aborted) {
        return false
      }
      if (isFloatingWorkspaceId(worktreeId)) {
        return host === 'local'
      }
      const state = get()
      const row = state.getKnownWorktreeById(worktreeId, host)
      // A popped-out tab can still be forwarded to its owner without a local catalog row.
      return row
        ? canActivateWorktree(state, row)
        : !!tabId && !isTabOwnedByThisWindow(worktreeId, tabId, host)
    }
  }
}
