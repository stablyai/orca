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
import type { WorktreeDeleteState } from './worktree-delete-state-types'
import type { WorktreeSliceGet, WorktreeSliceSet } from '../listing/worktree-slice-types'

// A scan stays immutable between removals. Recheck the live catalog and active host across awaits.
const noScanTwin = new WeakMap<readonly unknown[], Map<string, ExecutionHostId>>()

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
  const candidates = state.workspaceCleanupScan?.candidates
  if (ignoreWorkspaceCleanupScanSurvivors || !candidates?.length) {
    return null
  }
  const checked = noScanTwin.get(candidates) ?? new Map<string, ExecutionHostId>()
  if (checked.get(worktreeId) === requiredExecutionHostId) {
    return null
  }
  for (const candidate of candidates) {
    if (candidate.worktreeId === worktreeId) {
      const hostId = resolveWorkspaceCleanupRemovalHostId(candidate)
      if (hostId && hostId !== requiredExecutionHostId) {
        return hostId
      }
    }
  }
  checked.set(worktreeId, requiredExecutionHostId)
  noScanTwin.set(candidates, checked)
  return null
}

type PendingDeletion = { key: string; mark: WorktreeDeleteState | undefined }

export function dropConfirmedHostRow(
  set: WorktreeSliceSet,
  worktreeId: string,
  requiredExecutionHostId: ExecutionHostId,
  fallbackSurvivingHostId: ExecutionHostId | null = null,
  ignoreWorkspaceCleanupScanSurvivors = false,
  pending?: PendingDeletion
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
    // A late twin can change which key the row reads, or own a new deletion at that key.
    let nextDeleteState = state.deleteStateByWorktreeId
    if (pending?.mark && nextDeleteState[pending.key] === pending.mark) {
      nextDeleteState = { ...nextDeleteState }
      delete nextDeleteState[pending.key]
    }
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
  ignoreScan: boolean,
  pending: PendingDeletion
): boolean {
  if (!requiredExecutionHostId) {
    return false
  }
  const survivor =
    resolveSameIdSurvivingHostId(get(), worktreeId, requiredExecutionHostId, ignoreScan) ??
    fallbackSurvivingHostId
  return (
    survivor !== null &&
    dropConfirmedHostRow(set, worktreeId, requiredExecutionHostId, survivor, ignoreScan, pending)
  )
}
