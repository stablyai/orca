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
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import { worktreeWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import { resolveWorkspaceCleanupRemovalHostId } from '../../../../../../shared/workspace-cleanup/workspace-cleanup-host-identity'
import {
  forgetAuthoritativelyRemovedWorktrees,
  rememberAuthoritativelyRemovedWorktrees
} from '../listing/authoritative-worktree-removal-memory'
import { unhostedWorktreesMatchRefreshHost } from '../listing/worktree-host-ownership'
import { resolveOwner } from '@/lib/workspace/ownership/resolve-owner'
import { resolveExactWorktreeRoute } from '@/lib/workspace/ownership/worktree-owner-route'
import type { WorktreeOperationOwnerRecord } from '@/lib/workspace/ownership/worktree-operation-route'
import { worktreeOwnerHostIds } from '@/lib/workspace/ownership/workspace-catalog-owner-index'
import { runAsAutomaticDeselection } from '@/store/workspaces/selection/active-worktree-deselection-intent'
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

// Capture once. A later catalog can reuse either the SSH target or its publisher.
export function removalHostIds(
  state: RemovalState,
  worktreeId: string,
  hostId: ExecutionHostId | null | undefined
): ReadonlySet<ExecutionHostId> {
  const hosts = new Set<ExecutionHostId>()
  if (hostId) {
    const owner = resolveOwner(state, { workspaceId: worktreeId, hostId })
    if (owner.kind !== 'resolved') {
      return hosts
    }
    hosts.add(hostId)
    const { endpoint, at } = owner.owner
    if (endpoint.kind === 'environment') {
      hosts.add(toRuntimeExecutionHostId(endpoint.environmentId))
    }
    if (at !== 'local') {
      hosts.add(at)
    }
  }
  return hosts
}

function survivingRowHost(
  state: RemovalState,
  row: WorktreeOperationOwnerRecord,
  hostId: ExecutionHostId,
  removedHosts: ReadonlySet<ExecutionHostId>
): ExecutionHostId | null {
  if (!row.hostId && !row.runtimeOwnerEnvironmentId) {
    return unhostedWorktreesMatchRefreshHost(state, row.repoId, hostId) ? null : 'local'
  }
  const aliases = worktreeOwnerHostIds(row)
  const otherHost = aliases.find((alias) => !removedHosts.has(alias))
  if (otherHost) {
    return otherHost
  }
  // A direct SSH row is distinct from the same target behind a server.
  if (!row.runtimeOwnerEnvironmentId && row.hostId?.startsWith('ssh:')) {
    const route = resolveExactWorktreeRoute(state, row)
    const publisher = route.kind === 'resolved' && route.route.runtimeEnvironmentId
    if (publisher) {
      const runtime = toRuntimeExecutionHostId(publisher)
      return removedHosts.has(runtime) ? null : runtime
    }
    if (removedHosts.size > 1 || route.kind === 'ambiguous') {
      return row.hostId
    }
  }
  return null
}

export function hasConflictingRemovalOwner(
  state: RemovalState,
  worktreeId: string,
  hostId: ExecutionHostId,
  removedHosts: ReadonlySet<ExecutionHostId>
): boolean {
  return ownerRows(state, worktreeId).some(
    (row) =>
      worktreeOwnerHostIds(row).includes(hostId) &&
      survivingRowHost(state, row, hostId, removedHosts) !== null
  )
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
    const survivor = survivingRowHost(state, row, requiredExecutionHostId, removedHosts)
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
  const removedHosts = admitted ?? removalHostIds(state, worktreeId, hostId)
  const matches = (row: Worktree) =>
    row.id === worktreeId && (!hostId || !survivingRowHost(state, row, hostId, removedHosts))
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
  let sharedHost = false
  requestVirtualizedScrollAnchorRecord('[data-worktree-sidebar]')
  const dropRow = (state: RemovalState) => {
    const removedHosts = admitted ?? removalHostIds(state, worktreeId, requiredExecutionHostId)
    const exclusiveHosts = new Set(
      [...removedHosts].filter(
        (host) => !hasConflictingRemovalOwner(state, worktreeId, host, removedHosts)
      )
    )
    sharedHost = !exclusiveHosts.has(requiredExecutionHostId)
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
      exclusiveHosts.has(state.activeWorkspaceExecutionHostId)
    const removedStampTargets: ({ id: string; hostId: ExecutionHostId } | { identity: string })[] =
      [...exclusiveHosts].map((hostId) => ({ id: worktreeId, hostId }))
    const catalog = removeWorktreeCatalogRows(
      state,
      worktreeId,
      requiredExecutionHostId,
      removedHosts,
      (row) => {
        if (!row.hostId) {
          removedStampTargets.push({ identity: composeWorktreeHostIdentity(row.hostId, row.id) })
        }
      }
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
  }
  runAsAutomaticDeselection(() => set(dropRow))
  if (parseExecutionHostId(requiredExecutionHostId)?.kind === 'ssh') {
    if (sharedHost) {
      forgetAuthoritativelyRemovedWorktrees(requiredExecutionHostId, [worktreeId])
    } else {
      rememberAuthoritativelyRemovedWorktrees(requiredExecutionHostId, [worktreeId])
    }
  }
  return sameIdSurvives
}
