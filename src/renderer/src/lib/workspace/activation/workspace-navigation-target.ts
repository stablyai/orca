import { authorityKey } from '../../../../../shared/execution-host/host-authority'
import { focusFreeRouteStateOf } from '@/lib/editor/file-operations/editor-file-operation-provenance'
import { resolveOwner } from '../ownership/resolve-owner'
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

// An SSH target can move between publishers, and a publisher can switch SSH targets.
function captureOwner(state: AppState, workspaceId: string, hostId: ExecutionHostId) {
  const owner = resolveOwner(state, { workspaceId, hostId })
  const endpoint = owner.kind === 'resolved' ? owner.owner.endpoint : null
  const key = owner.kind === 'resolved' ? authorityKey(owner.owner) : null
  return {
    runtimeEnvironmentId: endpoint?.kind === 'environment' ? endpoint.environmentId : null,
    matches: (current: AppState, host?: ExecutionHostId) => {
      const next = host
        ? resolveOwner(current, { workspaceId, hostId: host })
        : resolveOwner(focusFreeRouteStateOf(current), { workspaceId })
      return next.kind === 'resolved' && authorityKey(next.owner) === key
    }
  }
}

// Pin the destination's host when the user acts. Recheck the live catalog on commit and recovery.
export function workspaceNavigationTarget(
  get: () => AppState,
  worktreeId: string,
  executionHostId: ExecutionHostId = get().getKnownWorktreeById(worktreeId)?.hostId ?? 'local'
) {
  const target = hostWorktreeTarget({ id: worktreeId, hostId: executionHostId })
  const owner = captureOwner(get(), worktreeId, executionHostId)
  return {
    worktreeId,
    executionHostId,
    isLive: () => {
      const state = get()
      const row = selectWorkspaceByHostTarget(state, target)
      return !!row && owner.matches(state, executionHostId) && canActivateWorktree(state, row)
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
  const initial = get()
  const host = executionHostId ?? implicitRevealHost(initial, worktreeId)
  const owner = captureOwner(initial, worktreeId, host)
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
      if (!owner.matches(state, host)) {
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
