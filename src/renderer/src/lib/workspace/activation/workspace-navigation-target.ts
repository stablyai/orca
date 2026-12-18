import {
  resolveWorkspaceAuthority,
  sameWorkspaceAuthority
} from '../ownership/workspace-catalog-authority'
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

function captureOwner(state: AppState, workspaceId: string, requested?: ExecutionHostId) {
  const owner = resolveWorkspaceAuthority(state, workspaceId, requested)
  // Detected-only paired rows can be indexed solely under their runtime.
  const host =
    requested ??
    owner?.hosts.find((id) => state.getKnownWorktreeById(workspaceId, id)) ??
    owner?.hosts[0] ??
    'local'
  const matches = (current: AppState, hostId?: ExecutionHostId) =>
    sameWorkspaceAuthority(owner, resolveWorkspaceAuthority(current, workspaceId, hostId))
  return {
    host,
    runtimeEnvironmentId: owner?.runtimeEnvironmentId ?? null,
    matches,
    isCurrent: (current: AppState) => matches(current, requested)
  }
}

// Pin the destination's host when the user acts. Recheck the live catalog on commit and recovery.
export function workspaceNavigationTarget(
  get: () => AppState,
  worktreeId: string,
  executionHostId?: ExecutionHostId
) {
  const owner = captureOwner(get(), worktreeId, executionHostId)
  const target = hostWorktreeTarget({ id: worktreeId, hostId: owner.host })
  return {
    worktreeId,
    executionHostId: owner.host,
    isLive: () => {
      const state = get()
      const row = selectWorkspaceByHostTarget(state, target)
      return !!row && owner.isCurrent(state) && canActivateWorktree(state, row)
    }
  }
}

// IPC reveals can also address detected checkouts, teammate views and the floating panel.
export function workspaceRevealTarget(
  get: () => AppState,
  { worktreeId, executionHostId }: { worktreeId: string; executionHostId?: ExecutionHostId | null },
  signal?: AbortSignal
) {
  const initial = get()
  const owner = captureOwner(initial, worktreeId, executionHostId ?? undefined)
  const { host } = owner
  const known = !!initial.getKnownWorktreeById(worktreeId, host)
  return {
    worktreeId,
    executionHostId: host,
    runtimeEnvironmentId: owner.runtimeEnvironmentId,
    known,
    ownsTab: owner.matches,
    signal,
    isLive: (tabId?: string) => {
      if (signal?.aborted) {
        return false
      }
      if (isFloatingWorkspaceId(worktreeId)) {
        return host === 'local'
      }
      const state = get()
      if (!owner.isCurrent(state)) {
        return false
      }
      const row = state.getKnownWorktreeById(worktreeId, host)
      // Only an explicit request for an absent, popped-out tab can bypass the catalog.
      return row
        ? canActivateWorktree(state, row)
        : !known && !!executionHostId && !!tabId && !isTabOwnedByThisWindow(worktreeId, tabId, host)
    }
  }
}
