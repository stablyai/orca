import {
  getRepoExecutionHostId,
  parseExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import type {
  WorkspaceSpaceAnalysis,
  WorkspaceSpaceWorktreeMeasurement
} from '../../../../../shared/workspace-disk-space/workspace-space-types'
import { isRemovedRuntimeHostId } from '../../host-catalog/removed-runtime-host-rows'
import type { AppState } from '../../types'

export type DesktopWorkspaceSpaceSanitizeState = Pick<
  Partial<AppState>,
  | 'removedRuntimeEnvironmentIds'
  | 'runtimeEnvironments'
  | 'runtimeEnvironmentCatalogHydrated'
  | 'repos'
>

const retiredOwnerCutoffByEnvironmentId = new Map<string, number>()

export function recordRetiredSpaceOwners(
  environmentIds: readonly string[],
  now = Date.now()
): void {
  for (const id of environmentIds) {
    retiredOwnerCutoffByEnvironmentId.set(id, now)
  }
}

export function clearSupersededRetiredSpaceOwners(scannedAt: number): void {
  for (const [id, invalidatedAt] of retiredOwnerCutoffByEnvironmentId) {
    if (scannedAt > invalidatedAt) {
      retiredOwnerCutoffByEnvironmentId.delete(id)
    }
  }
}

export function omitRemovedRuntimeHostsFromAnalysis(
  analysis: WorkspaceSpaceAnalysis,
  removedEnvironmentIds: ReadonlySet<string>
): WorkspaceSpaceAnalysis | null {
  if (removedEnvironmentIds.size === 0) {
    return analysis
  }
  const repos = analysis.repos.filter(
    (repo) => !isRemovedRuntimeHostId(repo.executionHostId ?? null, removedEnvironmentIds)
  )
  const worktrees = analysis.worktrees.filter(
    (row) => !isRemovedRuntimeHostId(row.executionHostId ?? null, removedEnvironmentIds)
  )
  if (repos.length === analysis.repos.length && worktrees.length === analysis.worktrees.length) {
    return analysis
  }
  if (repos.length === 0 && worktrees.length === 0) {
    return null
  }
  return {
    ...analysis,
    totalSizeBytes: worktrees.reduce((sum, row) => sum + row.sizeBytes, 0),
    reclaimableBytes: worktrees.reduce((sum, row) => sum + row.reclaimableBytes, 0),
    worktreeCount: worktrees.length,
    scannedWorktreeCount: worktrees.filter((row) => row.status === 'ok').length,
    unavailableWorktreeCount:
      worktrees.filter((row) => row.status !== 'ok').length +
      repos.filter((repo) => repo.error !== null).length,
    repos,
    worktrees
  }
}

function staleEnvironmentIdsForTimestamp(
  state: DesktopWorkspaceSpaceSanitizeState,
  timestamp: number
): Set<string> {
  const stale = new Set(state.removedRuntimeEnvironmentIds ?? [])
  for (const [id, invalidatedAt] of retiredOwnerCutoffByEnvironmentId) {
    if (timestamp <= invalidatedAt) {
      stale.add(id)
    }
  }
  for (const env of state.runtimeEnvironments ?? []) {
    const revision = env.pairingRevision ?? env.createdAt
    if (revision > timestamp) {
      stale.add(env.id)
    }
  }
  return stale
}

function knownRuntimeEnvironmentIds(state: DesktopWorkspaceSpaceSanitizeState): Set<string> {
  const known = new Set((state.runtimeEnvironments ?? []).map((env) => env.id))
  for (const repo of state.repos ?? []) {
    const parsed = parseExecutionHostId(getRepoExecutionHostId(repo))
    if (parsed?.kind === 'runtime') {
      known.add(parsed.environmentId)
    }
  }
  return known
}

function collectUnknownRuntimeOwnerIds(
  rows: readonly { executionHostId?: string }[],
  known: ReadonlySet<string>,
  target: Set<string>
): void {
  for (const row of rows) {
    const parsed = parseExecutionHostId(row.executionHostId)
    if (parsed?.kind === 'runtime' && !known.has(parsed.environmentId)) {
      target.add(parsed.environmentId)
    }
  }
}

export function sanitizeDesktopWorkspaceSpaceAnalysis(
  analysis: WorkspaceSpaceAnalysis,
  state: DesktopWorkspaceSpaceSanitizeState
): WorkspaceSpaceAnalysis | null {
  const stale = staleEnvironmentIdsForTimestamp(state, analysis.scannedAt)
  if (state.runtimeEnvironmentCatalogHydrated) {
    const known = knownRuntimeEnvironmentIds(state)
    collectUnknownRuntimeOwnerIds(analysis.repos, known, stale)
    collectUnknownRuntimeOwnerIds(analysis.worktrees, known, stale)
  }
  return omitRemovedRuntimeHostsFromAnalysis(analysis, stale)
}

export function sanitizeDesktopWorkspaceSpaceMeasurements(
  measurements: readonly WorkspaceSpaceWorktreeMeasurement[],
  state: DesktopWorkspaceSpaceSanitizeState,
  startedAt: number
): WorkspaceSpaceWorktreeMeasurement[] {
  const stale = staleEnvironmentIdsForTimestamp(state, startedAt)
  if (state.runtimeEnvironmentCatalogHydrated) {
    collectUnknownRuntimeOwnerIds(measurements, knownRuntimeEnvironmentIds(state), stale)
  }
  if (stale.size === 0) {
    return [...measurements]
  }
  return measurements.filter((row) => !isRemovedRuntimeHostId(row.executionHostId ?? null, stale))
}

export function retireDesktopWorkspaceSpaceState(
  state: AppState,
  invalidated: ReadonlySet<string>
): Partial<AppState> {
  const nextAnalysis = state.workspaceSpaceAnalysis
    ? omitRemovedRuntimeHostsFromAnalysis(state.workspaceSpaceAnalysis, invalidated)
    : null
  const nextMeasurements = state.workspaceSpaceMeasurements.filter(
    (row) => !isRemovedRuntimeHostId(row.executionHostId ?? null, invalidated)
  )
  if (
    nextAnalysis === state.workspaceSpaceAnalysis &&
    nextMeasurements.length === state.workspaceSpaceMeasurements.length
  ) {
    return state
  }
  return {
    workspaceSpaceAnalysis: nextAnalysis,
    workspaceSpaceScopeKey: nextAnalysis === null ? null : state.workspaceSpaceScopeKey,
    workspaceSpaceMeasurements:
      nextMeasurements.length === state.workspaceSpaceMeasurements.length
        ? state.workspaceSpaceMeasurements
        : nextMeasurements
  }
}
