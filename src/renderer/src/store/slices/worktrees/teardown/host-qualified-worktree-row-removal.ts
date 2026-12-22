import { requestVirtualizedScrollAnchorRecord } from '@/lib/list-interaction/virtualized-scrolling/requestVirtualizedScrollAnchorRecord'
import { getWorktreeOperationOwnerHostIds } from '@/lib/workspace/ownership/worktree-operation-route'
import {
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import { resolveWorkspaceCleanupRemovalHostId } from '../../../../../../shared/workspace-cleanup/workspace-cleanup-host-identity'
import { rememberAuthoritativelyRemovedWorktrees } from '../listing/authoritative-worktree-removal-memory'
import { worktreeHostMatchOptions, worktreeMatchesHost } from '../listing/worktree-host-ownership'
import { composeWorktreeHostIdentity } from '../../../../../../shared/worktree/host-qualified-identity'
import { retireWorkspaceActivityStamps } from '../session/workspace-activity-stamps'
import { getWorktreeDeleteStateKey } from './worktree-delete-state'
import type { WorktreeSliceGet, WorktreeSliceSet } from '../listing/worktree-slice-types'

export function resolveSameIdSurvivingHostId(
  state: ReturnType<WorktreeSliceGet>,
  worktreeId: string,
  requiredExecutionHostId: ExecutionHostId | null,
  ignoreWorkspaceCleanupScanSurvivors = false
): ExecutionHostId | null {
  if (requiredExecutionHostId === null) {
    return null
  }
  const catalogHostId = getWorktreeOperationOwnerHostIds(state, worktreeId).find(
    (ownerHostId) => ownerHostId !== requiredExecutionHostId
  )
  if (catalogHostId) {
    return catalogHostId
  }
  if (
    state.activeWorktreeId === worktreeId &&
    state.activeWorkspaceExecutionHostId !== null &&
    state.activeWorkspaceExecutionHostId !== requiredExecutionHostId
  ) {
    return state.activeWorkspaceExecutionHostId
  }
  if (ignoreWorkspaceCleanupScanSurvivors) {
    return null
  }
  for (const candidate of state.workspaceCleanupScan?.candidates ?? []) {
    if (candidate.worktreeId === worktreeId) {
      const hostId = resolveWorkspaceCleanupRemovalHostId(candidate)
      if (hostId && hostId !== requiredExecutionHostId) {
        return hostId
      }
    }
  }
  return null
}

export function preservesSameIdRendererState(
  state: ReturnType<WorktreeSliceGet>,
  worktreeId: string,
  requiredExecutionHostId: ExecutionHostId | null
): boolean {
  return resolveSameIdSurvivingHostId(state, worktreeId, requiredExecutionHostId) !== null
}

export function dropConfirmedHostRow(
  set: WorktreeSliceSet,
  worktreeId: string,
  requiredExecutionHostId: ExecutionHostId,
  fallbackSurvivingHostId: ExecutionHostId | null = null,
  ignoreWorkspaceCleanupScanSurvivors = false
): boolean {
  let sameIdSurvives = false
  requestVirtualizedScrollAnchorRecord('[data-worktree-sidebar]')
  set((state) => {
    const removedActiveHost =
      state.activeWorktreeId === worktreeId &&
      state.activeWorkspaceExecutionHostId === requiredExecutionHostId
    const scanSurvivingHostId = ignoreWorkspaceCleanupScanSurvivors
      ? undefined
      : state.workspaceCleanupScan?.candidates
          .filter((candidate) => candidate.worktreeId === worktreeId)
          .map(resolveWorkspaceCleanupRemovalHostId)
          .find(
            (ownerHostId): ownerHostId is ExecutionHostId =>
              ownerHostId !== null && ownerHostId !== requiredExecutionHostId
          )
    const survivingHostId = removedActiveHost
      ? (getWorktreeOperationOwnerHostIds(state, worktreeId).find(
          (ownerHostId) => ownerHostId !== requiredExecutionHostId
        ) ??
        scanSurvivingHostId ??
        fallbackSurvivingHostId)
      : null
    const removedStampTargets: ({ id: string; hostId: ExecutionHostId } | { identity: string })[] =
      [{ id: worktreeId, hostId: requiredExecutionHostId }]
    const nextWorktreesByRepo = { ...state.worktreesByRepo }
    for (const [candidateRepoId, worktrees] of Object.entries(nextWorktreesByRepo)) {
      const matchOptions = worktreeHostMatchOptions(state, candidateRepoId, requiredExecutionHostId)
      nextWorktreesByRepo[candidateRepoId] = worktrees.filter((worktree) => {
        if (
          worktree.id === worktreeId &&
          worktreeMatchesHost(worktree, requiredExecutionHostId, matchOptions)
        ) {
          removedStampTargets.push({
            identity: composeWorktreeHostIdentity(worktree.hostId, worktree.id)
          })
          return false
        }
        return true
      })
    }
    let nextDetectedWorktreesByRepo = state.detectedWorktreesByRepo
    for (const [candidateRepoId, result] of Object.entries(state.detectedWorktreesByRepo)) {
      const matchOptions = worktreeHostMatchOptions(state, candidateRepoId, requiredExecutionHostId)
      const worktrees = result.worktrees.filter(
        (worktree) =>
          worktree.id !== worktreeId ||
          !worktreeMatchesHost(worktree, requiredExecutionHostId, matchOptions)
      )
      if (worktrees.length === result.worktrees.length) {
        continue
      }
      if (nextDetectedWorktreesByRepo === state.detectedWorktreesByRepo) {
        nextDetectedWorktreesByRepo = { ...state.detectedWorktreesByRepo }
      }
      nextDetectedWorktreesByRepo[candidateRepoId] = { ...result, worktrees }
    }
    sameIdSurvives =
      resolveSameIdSurvivingHostId(
        {
          ...state,
          worktreesByRepo: nextWorktreesByRepo,
          detectedWorktreesByRepo: nextDetectedWorktreesByRepo
        },
        worktreeId,
        requiredExecutionHostId,
        ignoreWorkspaceCleanupScanSurvivors
      ) !== null || fallbackSurvivingHostId !== null
    const nextDeleteState = { ...state.deleteStateByWorktreeId }
    delete nextDeleteState[getWorktreeDeleteStateKey(state, worktreeId, requiredExecutionHostId)]
    return {
      worktreesByRepo: nextWorktreesByRepo,
      ...(nextDetectedWorktreesByRepo !== state.detectedWorktreesByRepo
        ? { detectedWorktreesByRepo: nextDetectedWorktreesByRepo }
        : {}),
      deleteStateByWorktreeId: nextDeleteState,
      ...retireWorkspaceActivityStamps(state, removedStampTargets),
      ...(removedActiveHost
        ? {
            activeWorktreeId: survivingHostId ? worktreeId : null,
            activeWorkspaceExecutionHostId: survivingHostId
          }
        : {}),
      sortEpoch: state.sortEpoch + 1
    }
  })
  if (parseExecutionHostId(requiredExecutionHostId)?.kind === 'ssh') {
    rememberAuthoritativelyRemovedWorktrees(requiredExecutionHostId, [worktreeId])
  }
  return sameIdSurvives
}

export function prepareHostScopedRemovalCompletion(
  set: WorktreeSliceSet,
  get: WorktreeSliceGet,
  worktreeId: string,
  requiredExecutionHostId: ExecutionHostId | null,
  fallbackSurvivingHostId: ExecutionHostId | null,
  ignoreScan: boolean
): boolean {
  if (!requiredExecutionHostId) {
    return false
  }
  const survivor =
    resolveSameIdSurvivingHostId(get(), worktreeId, requiredExecutionHostId, ignoreScan) ??
    fallbackSurvivingHostId
  return (
    survivor !== null &&
    dropConfirmedHostRow(set, worktreeId, requiredExecutionHostId, survivor, ignoreScan)
  )
}
