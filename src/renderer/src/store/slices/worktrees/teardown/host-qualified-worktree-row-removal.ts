import { requestVirtualizedScrollAnchorRecord } from '@/lib/list-interaction/virtualized-scrolling/requestVirtualizedScrollAnchorRecord'
import { getWorktreeOperationOwnerHostIds } from '@/lib/workspace/ownership/worktree-operation-route'
import {
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import { resolveWorkspaceCleanupRemovalHostId } from '../../../../../../shared/workspace-cleanup/workspace-cleanup-host-identity'
import { rememberAuthoritativelyRemovedWorktrees } from '../listing/authoritative-worktree-removal-memory'
import { worktreeHostMatchOptions, worktreeMatchesHost } from '../listing/worktree-host-ownership'
import { worktreeOwnerHostIds } from '@/lib/workspace/ownership/workspace-catalog-owner-index'
import { recordDraft } from '@/store/record-transitions/keyed-record-transitions'
import { removeDeleteStatesForWorktreeIds } from './worktree-delete-state'
import type { Worktree } from '../../../../../../shared/worktree/types'
import { composeWorktreeHostIdentity } from '../../../../../../shared/worktree/host-qualified-identity'
import { retireWorkspaceActivityStamps } from '../session/workspace-activity-stamps'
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
  return (
    state.workspaceCleanupScan?.candidates
      .map((candidate) => ({ candidate, hostId: resolveWorkspaceCleanupRemovalHostId(candidate) }))
      .find(
        ({ candidate, hostId }) =>
          candidate.worktreeId === worktreeId &&
          hostId !== null &&
          hostId !== requiredExecutionHostId
      )?.hostId ?? null
  )
}

export function preservesSameIdRendererState(
  state: ReturnType<WorktreeSliceGet>,
  worktreeId: string,
  requiredExecutionHostId: ExecutionHostId | null
): boolean {
  return resolveSameIdSurvivingHostId(state, worktreeId, requiredExecutionHostId) !== null
}

// Discovery can resolve either catalog, so retire both rows in the write clearing the deletion flag.
export function removeWorktreeCatalogRows(
  state: ReturnType<WorktreeSliceGet>,
  worktreeId: string,
  hostId: ExecutionHostId | undefined,
  onRemoveVisible?: (row: Worktree) => void
) {
  const removedHosts = new Set(hostId ? [hostId] : [])
  const matches = (row: Worktree) =>
    row.id === worktreeId &&
    (!hostId ||
      row.hostId === hostId ||
      worktreeMatchesHost(row, hostId, worktreeHostMatchOptions(state, row.repoId, hostId)))
  function withoutRemoved<T extends Worktree>(rows: T[], removed?: (row: Worktree) => void): T[] {
    if (!rows.some(matches)) {
      return rows
    }
    return rows.filter((row) => {
      if (!matches(row)) {
        return true
      }
      if (row.hostId || row.runtimeOwnerEnvironmentId) {
        for (const alias of worktreeOwnerHostIds(row)) {
          removedHosts.add(alias)
        }
      }
      removed?.(row)
      return false
    })
  }
  const visible = recordDraft(state.worktreesByRepo)
  for (const [repoId, rows] of Object.entries(state.worktreesByRepo)) {
    visible.set(repoId, withoutRemoved(rows, onRemoveVisible))
  }
  const detected = recordDraft(state.detectedWorktreesByRepo)
  for (const [repoId, result] of Object.entries(state.detectedWorktreesByRepo)) {
    const worktrees = withoutRemoved(result.worktrees)
    if (worktrees !== result.worktrees) {
      detected.set(repoId, { ...result, worktrees })
    }
  }

  const worktreesByRepo = visible.finish()
  const detectedWorktreesByRepo = detected.finish()
  const catalog = {
    ...(worktreesByRepo !== state.worktreesByRepo ? { worktreesByRepo } : {}),
    ...(detectedWorktreesByRepo !== state.detectedWorktreesByRepo
      ? { detectedWorktreesByRepo }
      : {})
  }
  if (!hostId) {
    return {
      ...catalog,
      deleteStateByWorktreeId: removeDeleteStatesForWorktreeIds(
        state.deleteStateByWorktreeId,
        new Set([worktreeId])
      )
    }
  }
  const deletions = recordDraft(state.deleteStateByWorktreeId)
  for (const host of removedHosts) {
    deletions.delete(composeWorktreeHostIdentity(host, worktreeId))
  }
  const legacyHost = deletions.get(worktreeId)?.executionHostId
  if (!legacyHost || removedHosts.has(legacyHost)) {
    deletions.delete(worktreeId)
  }
  return { ...catalog, deleteStateByWorktreeId: deletions.finish() }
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
    const catalog = removeWorktreeCatalogRows(state, worktreeId, requiredExecutionHostId, (row) =>
      removedStampTargets.push({ identity: composeWorktreeHostIdentity(row.hostId, row.id) })
    )
    sameIdSurvives =
      resolveSameIdSurvivingHostId(
        { ...state, ...catalog },
        worktreeId,
        requiredExecutionHostId,
        ignoreWorkspaceCleanupScanSurvivors
      ) !== null || fallbackSurvivingHostId !== null
    return {
      ...catalog,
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
  worktreeId: string,
  requiredExecutionHostId: ExecutionHostId,
  fallbackSurvivingHostId: ExecutionHostId | null,
  ignoreWorkspaceCleanupScanSurvivors = false
): boolean {
  return dropConfirmedHostRow(
    set,
    worktreeId,
    requiredExecutionHostId,
    fallbackSurvivingHostId,
    ignoreWorkspaceCleanupScanSurvivors
  )
}
