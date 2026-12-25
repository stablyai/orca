import { requestVirtualizedScrollAnchorRecord } from '@/lib/list-interaction/virtualized-scrolling/requestVirtualizedScrollAnchorRecord'
import { getWorktreeOperationOwnerHostIds } from '@/lib/workspace/ownership/worktree-operation-route'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import {
  prepareHostScopedRemovalCompletion,
  resolveSameIdSurvivingHostId
} from './host-qualified-worktree-row-removal'
import type { WorktreeDeleteState } from './worktree-delete-state-types'
import type { AppState, AppStoreGet, AppStoreSet } from '../../../types'

type PendingDeletion = { key: string; mark?: WorktreeDeleteState; via?: string | null }
type OrphanRowIdentity = { instanceId?: string; identity?: { instanceId?: string } }

function findUnstampedOrphanSurvivingHostId(
  state: AppState,
  worktreeId: string
): ExecutionHostId | null {
  return (
    getWorktreeOperationOwnerHostIds(state, worktreeId)[0] ??
    (state.activeWorktreeId === worktreeId ? state.activeWorkspaceExecutionHostId : null)
  )
}

export function hasRemovalTwin(
  state: AppState,
  args: {
    worktreeId: string
    completionHostId: ExecutionHostId | null
    sameIdSurvivingHostId: ExecutionHostId | null
    forgetLocalOnly: boolean
    ignoreScan: boolean
  }
): boolean {
  if (args.sameIdSurvivingHostId != null) {
    return true
  }
  return args.completionHostId === null
    ? args.forgetLocalOnly && findUnstampedOrphanSurvivingHostId(state, args.worktreeId) !== null
    : resolveSameIdSurvivingHostId(
        state,
        args.worktreeId,
        args.completionHostId,
        args.ignoreScan
      ) !== null
}

/** Omit only the unstamped orphan row when another host published a same-ID row while forgetLocal ran. */
function dropUnstampedOrphanRowIfTwinExists(
  set: AppStoreSet,
  get: AppStoreGet,
  worktreeId: string,
  originalRow: OrphanRowIdentity | undefined,
  pending: PendingDeletion
): boolean {
  const survivingHostId = findUnstampedOrphanSurvivingHostId(get(), worktreeId)
  if (!survivingHostId) {
    return false
  }
  const originalInstanceId = originalRow?.instanceId ?? originalRow?.identity?.instanceId
  const matchesOrphan = (
    row: OrphanRowIdentity & {
      id: string
      hostId?: ExecutionHostId
      runtimeOwnerEnvironmentId?: string
    }
  ) =>
    row.id === worktreeId &&
    !row.hostId &&
    !row.runtimeOwnerEnvironmentId &&
    (!originalInstanceId || (row.instanceId ?? row.identity?.instanceId) === originalInstanceId)
  requestVirtualizedScrollAnchorRecord('[data-worktree-sidebar]')
  set((state) => {
    const nextWorktreesByRepo = { ...state.worktreesByRepo }
    let changed = false
    for (const [candidateRepoId, worktrees] of Object.entries(nextWorktreesByRepo)) {
      const filtered = worktrees.filter((row) => !matchesOrphan(row))
      if (filtered.length !== worktrees.length) {
        nextWorktreesByRepo[candidateRepoId] = filtered
        changed = true
      }
    }
    let nextDeleteState = state.deleteStateByWorktreeId
    if (pending.mark && nextDeleteState[pending.key] === pending.mark) {
      nextDeleteState = { ...nextDeleteState }
      delete nextDeleteState[pending.key]
    }
    const promoteActive =
      state.activeWorktreeId === worktreeId && state.activeWorkspaceExecutionHostId === null
    return {
      ...(changed ? { worktreesByRepo: nextWorktreesByRepo, sortEpoch: state.sortEpoch + 1 } : {}),
      ...(nextDeleteState !== state.deleteStateByWorktreeId
        ? { deleteStateByWorktreeId: nextDeleteState }
        : {}),
      ...(promoteActive ? { activeWorkspaceExecutionHostId: survivingHostId } : {})
    }
  })
  return true
}

export function preserveRemovalTwin(
  set: AppStoreSet,
  get: AppStoreGet,
  args: {
    worktreeId: string
    completionHostId: ExecutionHostId | null
    sameIdSurvivingHostId: ExecutionHostId | null
    forgetLocalOnly: boolean
    ignoreScan: boolean
    originalRow: OrphanRowIdentity | undefined
    pending: PendingDeletion
  }
): boolean {
  if (args.forgetLocalOnly && !args.completionHostId) {
    return dropUnstampedOrphanRowIfTwinExists(
      set,
      get,
      args.worktreeId,
      args.originalRow,
      args.pending
    )
  }
  return prepareHostScopedRemovalCompletion(
    set,
    get,
    args.worktreeId,
    args.completionHostId,
    args.sameIdSurvivingHostId,
    args.ignoreScan,
    args.pending
  )
}
