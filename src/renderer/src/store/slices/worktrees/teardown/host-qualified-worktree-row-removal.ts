import { requestVirtualizedScrollAnchorRecord } from '@/lib/list-interaction/virtualized-scrolling/requestVirtualizedScrollAnchorRecord'
import {
  findIndexedWorktrees,
  findIndexedDetectedWorktrees
} from '@/lib/workspace/ownership/worktree-runtime-owner-index'
import {
  selectWorktreesByRepo,
  selectDetectedWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import {
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import { worktreeWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import { resolveWorkspaceCleanupRemovalHostId } from '../../../../../../shared/workspace-cleanup/workspace-cleanup-host-identity'
import { rememberAuthoritativelyRemovedWorktrees } from '../listing/authoritative-worktree-removal-memory'
import { unhostedWorktreesMatchRefreshHost } from '../listing/worktree-host-ownership'
import { worktreeOwnerHostIds } from '@/lib/workspace/ownership/workspace-catalog-owner-index'
import { recordDraft } from '@/store/record-transitions/keyed-record-transitions'
import { removeDeleteStatesForWorktreeIds } from './worktree-delete-state'
import type { Worktree } from '../../../../../../shared/worktree/types'
import { composeWorktreeHostIdentity } from '../../../../../../shared/worktree/host-qualified-identity'
import { retireWorkspaceActivityStamps } from '../session/workspace-activity-stamps'
import type { WorktreeSliceGet, WorktreeSliceSet } from '../listing/worktree-slice-types'

type RemovalState = ReturnType<WorktreeSliceGet>

function ownerRows(state: RemovalState, worktreeId: string) {
  return [
    ...findIndexedWorktrees(selectWorktreesByRepo(state), worktreeId),
    ...findIndexedDetectedWorktrees(selectDetectedWorktreesByRepo(state), worktreeId)
  ]
}

// A refresh can drop the paired row while the backend is removing it. Keep its aliases until teardown.
export function removalHostIds(
  state: RemovalState,
  worktreeId: string,
  hostId: ExecutionHostId | null | undefined,
  admitted?: ReadonlySet<ExecutionHostId>
): ReadonlySet<ExecutionHostId> {
  const hosts = new Set(admitted)
  if (!hostId) {
    return hosts
  }
  hosts.add(hostId)
  for (const row of ownerRows(state, worktreeId)) {
    const aliases = worktreeOwnerHostIds(row)
    if (aliases.includes(hostId)) {
      aliases.forEach((alias) => hosts.add(alias))
    }
  }
  return hosts
}

export function resolveSameIdSurvivingHostId(
  state: RemovalState,
  worktreeId: string,
  requiredExecutionHostId: ExecutionHostId | null,
  ignoreWorkspaceCleanupScanSurvivors = false,
  removedHosts = removalHostIds(state, worktreeId, requiredExecutionHostId),
  ...fallbacks: (ExecutionHostId | null | undefined)[]
): ExecutionHostId | null {
  if (!requiredExecutionHostId) {
    return null
  }
  for (const row of ownerRows(state, worktreeId)) {
    if (
      !row.hostId &&
      !row.runtimeOwnerEnvironmentId &&
      unhostedWorktreesMatchRefreshHost(state, row.repoId, requiredExecutionHostId)
    ) {
      continue
    }
    const survivor = worktreeOwnerHostIds(row).find((id) => !removedHosts.has(id))
    if (survivor) {
      return survivor
    }
  }
  const active = state.activeWorkspaceExecutionHostId
  if (state.activeWorktreeId === worktreeId && active && !removedHosts.has(active)) {
    return active
  }
  if (!ignoreWorkspaceCleanupScanSurvivors) {
    for (const candidate of state.workspaceCleanupScan?.candidates ?? []) {
      if (candidate.worktreeId === worktreeId) {
        const host = resolveWorkspaceCleanupRemovalHostId(candidate)
        if (host && !removedHosts.has(host)) {
          return host
        }
      }
    }
  }
  return fallbacks.find((host) => host && !removedHosts.has(host)) ?? null
}

// Discovery can resolve either catalog, so retire both rows in the write clearing the deletion flag.
export function removeWorktreeCatalogRows(
  state: ReturnType<WorktreeSliceGet>,
  worktreeId: string,
  hostId: ExecutionHostId | undefined,
  admitted?: ReadonlySet<ExecutionHostId>,
  onRemoveVisible?: (row: Worktree) => void
) {
  const removedHosts = removalHostIds(state, worktreeId, hostId, admitted)
  const matches = (row: Worktree) =>
    row.id === worktreeId &&
    (!hostId ||
      (row.hostId || row.runtimeOwnerEnvironmentId
        ? worktreeOwnerHostIds(row).every((id) => removedHosts.has(id))
        : unhostedWorktreesMatchRefreshHost(state, row.repoId, hostId)))
  function withoutRemoved<T extends Worktree>(rows: T[], removed?: (row: Worktree) => void): T[] {
    if (!rows.some(matches)) {
      return rows
    }
    return rows.filter((row) => {
      if (!matches(row)) {
        return true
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
  ignoreWorkspaceCleanupScanSurvivors = false,
  admitted?: ReadonlySet<ExecutionHostId>
): boolean {
  let sameIdSurvives = false
  requestVirtualizedScrollAnchorRecord('[data-worktree-sidebar]')
  set((state) => {
    const removedHosts = removalHostIds(state, worktreeId, requiredExecutionHostId, admitted)
    const survivingHostId = resolveSameIdSurvivingHostId(
      state,
      worktreeId,
      requiredExecutionHostId,
      ignoreWorkspaceCleanupScanSurvivors,
      removedHosts,
      fallbackSurvivingHostId
    )
    sameIdSurvives = survivingHostId !== null
    const removedActiveHost =
      state.activeWorktreeId === worktreeId &&
      state.activeWorkspaceExecutionHostId !== null &&
      removedHosts.has(state.activeWorkspaceExecutionHostId)
    const removedStampTargets: ({ id: string; hostId: ExecutionHostId } | { identity: string })[] =
      [...removedHosts].map((hostId) => ({ id: worktreeId, hostId }))
    const catalog = removeWorktreeCatalogRows(
      state,
      worktreeId,
      requiredExecutionHostId,
      removedHosts,
      (row) =>
        removedStampTargets.push({ identity: composeWorktreeHostIdentity(row.hostId, row.id) })
    )
    return {
      ...catalog,
      ...retireWorkspaceActivityStamps(state, removedStampTargets),
      ...(removedActiveHost
        ? {
            activeWorktreeId: survivingHostId ? worktreeId : null,
            activeWorkspaceExecutionHostId: survivingHostId,
            ...(!survivingHostId &&
            (state.activeWorkspaceKey === worktreeId ||
              state.activeWorkspaceKey === worktreeWorkspaceKey(worktreeId))
              ? { activeWorkspaceKey: null }
              : {})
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
