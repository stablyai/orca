import {
  resolveWorkspaceAuthority,
  sameWorkspaceAuthority
} from '../ownership/workspace-catalog-authority'
import { isTabOwnedByThisWindow } from '../ownership/window-ownership-client'
import { worktreeOwnerHostIds } from '../ownership/workspace-catalog-owner-index'
import { getDeleteStateForWorktreeHost } from '@/components/sidebar/workspace-actions/deletion/worktree-delete-state-host-match'
import type { AppState } from '@/store/types'
import { getRepoHostSummaries } from '@/store/slices/worktrees/listing/worktree-host-ownership'
import { findIndexedWorktreeOwnerForHost } from '../ownership/worktree-runtime-owner-index'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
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

// Saved rows from before host stamps are indexed as local. Only a sole repo can qualify one.
export function legacyNavigationRow(
  state: Pick<AppState, 'worktreesByRepo'> & Partial<Pick<AppState, 'repos'>>,
  id: string,
  hostId: ExecutionHostId
): Worktree | undefined {
  if (hostId === 'local' || !state.repos) {
    return
  }
  const row = findIndexedWorktreeOwnerForHost(selectWorktreesByRepo(state), id, 'local')
  if (
    row &&
    !row.hostId &&
    !row.runtimeOwnerEnvironmentId &&
    getRepoHostSummaries(state.repos).get(row.repoId)?.onlyHostId === hostId
  ) {
    return { ...row, hostId }
  }
  return undefined
}

export function knownNavigationWorktree(state: AppState, id: string, hostId?: ExecutionHostId) {
  return (
    state.getKnownWorktreeById(id, hostId) ??
    (hostId ? legacyNavigationRow(state, id, hostId) : undefined)
  )
}

function captureOwner(state: AppState, workspaceId: string, requested?: ExecutionHostId) {
  const owner = resolveWorkspaceAuthority(state, workspaceId, requested)
  // Detected-only paired rows can be indexed solely under their runtime.
  const host =
    requested ??
    owner?.hosts.find((id) => knownNavigationWorktree(state, workspaceId, id)) ??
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
      const row =
        selectWorkspaceByHostTarget(state, target) ??
        legacyNavigationRow(state, worktreeId, owner.host)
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
  const known = !!knownNavigationWorktree(initial, worktreeId, host)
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
      const row = knownNavigationWorktree(state, worktreeId, host)
      // Only an explicit request for an absent, popped-out tab can bypass the catalog.
      return row
        ? canActivateWorktree(state, row)
        : !known && !!executionHostId && !!tabId && !isTabOwnedByThisWindow(worktreeId, tabId, host)
    }
  }
}
