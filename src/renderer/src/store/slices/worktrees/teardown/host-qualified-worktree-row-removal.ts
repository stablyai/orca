import { requestVirtualizedScrollAnchorRecord } from '@/lib/list-interaction/virtualized-scrolling/requestVirtualizedScrollAnchorRecord'
import {
  resolveWorkspaceAuthority,
  sameWorkspaceAuthority,
  workspaceOwnerRows,
  worktreeRowAuthority,
  type WorkspaceOwnerRow
} from '@/lib/workspace/ownership/workspace-catalog-authority'
import {
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import { worktreeWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import { resolveWorkspaceCleanupRemovalHostId } from '../../../../../../shared/workspace-cleanup/workspace-cleanup-host-identity'
import {
  forgetAuthoritativelyRemovedWorktrees,
  rememberAuthoritativelyRemovedWorktrees
} from '../listing/authoritative-worktree-removal-memory'
import { resolveWorktreeOperationRouteForHost } from '@/lib/workspace/ownership/worktree-operation-route'
import { worktreeOwnerHostIds } from '@/lib/workspace/ownership/workspace-catalog-owner-index'
import { runAsAutomaticDeselection } from '@/store/workspaces/selection/active-worktree-deselection-intent'
import { recordDraft } from '@/store/record-transitions/keyed-record-transitions'
import { removeDeleteStatesForWorktreeIds } from './worktree-delete-state'
import type { Worktree } from '../../../../../../shared/worktree/types'
import { composeWorktreeHostIdentity } from '../../../../../../shared/worktree/host-qualified-identity'
import { retireWorkspaceActivityStamps } from '../session/workspace-activity-stamps'
import type { WorktreeSliceGet, WorktreeSliceSet } from '../listing/worktree-slice-types'

type RemovalState = ReturnType<WorktreeSliceGet>

export type RemovalOwner = {
  authority: ReturnType<typeof resolveWorkspaceAuthority>
  hosts: ReadonlySet<ExecutionHostId>
  instanceId?: string
}

export function captureRemovalOwner(
  state: RemovalState,
  worktreeId: string,
  hostId: ExecutionHostId | null | undefined,
  route = hostId ? resolveWorktreeOperationRouteForHost(state, worktreeId, hostId) : null
): RemovalOwner {
  const authority = hostId ? resolveWorkspaceAuthority(state, worktreeId, hostId) : undefined
  const hosts = new Set<ExecutionHostId>(hostId ? [hostId] : [])
  if (
    !hostId ||
    !authority?.hosts.includes(hostId) ||
    !route ||
    authority.runtimeEnvironmentId !== route.runtimeEnvironmentId
  ) {
    return { authority: undefined, hosts }
  }
  let instanceId: string | undefined
  for (const row of workspaceOwnerRows(state, worktreeId)) {
    if (!sameWorkspaceAuthority(authority, worktreeRowAuthority(state, row))) {
      continue
    }
    for (const host of worktreeOwnerHostIds(row)) {
      if (authority.hosts.includes(host)) {
        hosts.add(host)
      }
    }
    instanceId ??= row.instanceId || row.identity?.instanceId
  }
  return { authority, hosts, instanceId }
}

function changedOccupant(row: WorkspaceOwnerRow, removed: RemovalOwner): boolean {
  const { instanceId } = removed
  return (
    !!instanceId &&
    ((!!row.instanceId && row.instanceId !== instanceId) ||
      (!!row.identity?.instanceId && row.identity.instanceId !== instanceId))
  )
}

export function hasReplacementCheckout(
  state: RemovalState,
  worktreeId: string,
  removed: RemovalOwner
): boolean {
  return workspaceOwnerRows(state, worktreeId).some(
    (row) =>
      changedOccupant(row, removed) &&
      sameWorkspaceAuthority(removed.authority, worktreeRowAuthority(state, row))
  )
}

function survivingRowHost(
  state: RemovalState,
  row: WorkspaceOwnerRow,
  removed: RemovalOwner
): ExecutionHostId | null {
  const current = worktreeRowAuthority(state, row)
  if (sameWorkspaceAuthority(removed.authority, current) && !changedOccupant(row, removed)) {
    return null
  }
  const aliases =
    row.hostId || row.runtimeOwnerEnvironmentId
      ? worktreeOwnerHostIds(row)
      : (current?.hosts ?? worktreeOwnerHostIds(row))
  return aliases.find((host) => !removed.hosts.has(host)) ?? aliases[0]
}

export function hasConflictingRemovalOwner(
  state: RemovalState,
  worktreeId: string,
  hostId: ExecutionHostId,
  removed: RemovalOwner
): boolean {
  return workspaceOwnerRows(state, worktreeId).some((row) => {
    const current = worktreeRowAuthority(state, row)
    return (
      (!sameWorkspaceAuthority(removed.authority, current) || changedOccupant(row, removed)) &&
      (current?.hosts.includes(hostId) || worktreeOwnerHostIds(row).includes(hostId))
    )
  })
}

export function resolveSameIdSurvivingHostId(
  state: RemovalState,
  worktreeId: string,
  requiredExecutionHostId: ExecutionHostId | null,
  ignoreWorkspaceCleanupScanSurvivors = false,
  removedOwner = captureRemovalOwner(state, worktreeId, requiredExecutionHostId),
  ...fallbacks: (ExecutionHostId | null | undefined)[]
): ExecutionHostId | null {
  if (!requiredExecutionHostId) {
    return null
  }
  for (const row of workspaceOwnerRows(state, worktreeId)) {
    const survivor = survivingRowHost(state, row, removedOwner)
    if (survivor) {
      return survivor
    }
  }
  const active = state.activeWorkspaceExecutionHostId
  if (state.activeWorktreeId === worktreeId && active && !removedOwner.hosts.has(active)) {
    return active
  }
  if (!ignoreWorkspaceCleanupScanSurvivors) {
    for (const candidate of state.workspaceCleanupScan?.candidates ?? []) {
      if (candidate.worktreeId === worktreeId) {
        const host = resolveWorkspaceCleanupRemovalHostId(candidate)
        if (host && !removedOwner.hosts.has(host)) {
          return host
        }
      }
    }
  }
  return fallbacks.find((host) => host && !removedOwner.hosts.has(host)) ?? null
}

// Discovery can resolve either catalog, so retire both rows in the write clearing the deletion flag.
export function removeWorktreeCatalogRows(
  state: ReturnType<WorktreeSliceGet>,
  worktreeId: string,
  hostId: ExecutionHostId | undefined,
  admitted?: RemovalOwner,
  onRemoveVisible?: (row: Worktree) => void
) {
  const removedOwner = admitted ?? captureRemovalOwner(state, worktreeId, hostId)
  const matches = (row: Worktree) =>
    row.id === worktreeId && (!hostId || !survivingRowHost(state, row, removedOwner))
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
  for (const host of removedOwner.hosts) {
    deletions.delete(composeWorktreeHostIdentity(host, worktreeId))
  }
  const legacyHost = deletions.get(worktreeId)?.executionHostId
  if (!legacyHost || removedOwner.hosts.has(legacyHost)) {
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
  admitted?: RemovalOwner
): boolean {
  let sameIdSurvives = false
  let sharedHost = false
  requestVirtualizedScrollAnchorRecord('[data-worktree-sidebar]')
  const dropRow = (state: RemovalState) => {
    const removedOwner = admitted ?? captureRemovalOwner(state, worktreeId, requiredExecutionHostId)
    const exclusiveHosts = new Set(
      [...removedOwner.hosts].filter(
        (host) => !hasConflictingRemovalOwner(state, worktreeId, host, removedOwner)
      )
    )
    sharedHost = !exclusiveHosts.has(requiredExecutionHostId)
    const survivingHostId = resolveSameIdSurvivingHostId(
      state,
      worktreeId,
      requiredExecutionHostId,
      ignoreWorkspaceCleanupScanSurvivors,
      removedOwner,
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
      removedOwner,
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
