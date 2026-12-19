import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import { getActiveWebEnvironmentOrNull } from '../../../web/runtime/client/web-active-environment-ref'
import type {
  WorkspaceSpaceAnalysis,
  WorkspaceSpaceWorktreeMeasurement
} from '../../../../../shared/workspace-disk-space/workspace-space-types'
import { composeWorktreeHostIdentity } from '../../../../../shared/worktree/host-qualified-identity'
import type { WorktreeRemovalTarget } from '../../../../../shared/worktree/removal/removal'
import {
  isRemovedRuntimeEnvironmentId,
  isRemovedRuntimeHostId
} from '../../host-catalog/removed-runtime-host-rows'
import type { AppState } from '../../types'

export function clearedWorkspaceSpaceState(): {
  workspaceSpaceAnalysis: null
  workspaceSpaceScopeKey: null
  workspaceSpaceScanProgress: null
  workspaceSpaceScanError: null
  workspaceSpaceScanning: false
  workspaceSpaceMeasurements: WorkspaceSpaceWorktreeMeasurement[]
} {
  return {
    workspaceSpaceAnalysis: null,
    workspaceSpaceScopeKey: null,
    workspaceSpaceScanProgress: null,
    workspaceSpaceScanError: null,
    workspaceSpaceScanning: false,
    workspaceSpaceMeasurements: []
  }
}

export function workspaceSpaceErrorMessage(error: unknown): string {
  return readIpcErrorDetail(error) ?? String(error)
}

export function isWorkspaceSpaceScanCancelled(error: unknown): boolean {
  const message = workspaceSpaceErrorMessage(error).toLowerCase()
  return message.includes('workspace space scan cancelled') || message.includes('was cancelled')
}

export function removeDeletedWorkspaceSpaceMeasurements(
  measurements: readonly WorkspaceSpaceWorktreeMeasurement[],
  deletedWorktreeTargets: readonly (string | WorktreeRemovalTarget)[]
): WorkspaceSpaceWorktreeMeasurement[] {
  const deletedIds = new Set(
    deletedWorktreeTargets.flatMap((target) => (typeof target === 'string' ? [target] : []))
  )
  const deletedIdentities = new Set(
    deletedWorktreeTargets.flatMap((target) =>
      typeof target !== 'string'
        ? [composeWorktreeHostIdentity(target.executionHostId ?? undefined, target.id)]
        : []
    )
  )
  return measurements.filter(
    (measurement) =>
      !deletedIds.has(measurement.worktreeId) &&
      !deletedIdentities.has(
        composeWorktreeHostIdentity(measurement.executionHostId, measurement.worktreeId)
      )
  )
}

export function removeDeletedWorktreesFromAnalysis(
  analysis: WorkspaceSpaceAnalysis,
  deletedWorktreeTargets: readonly (string | WorktreeRemovalTarget)[]
): WorkspaceSpaceAnalysis {
  const deletedIds = new Set<string>()
  const deletedIdentities = new Set<string>()
  for (const target of deletedWorktreeTargets) {
    if (typeof target === 'string') {
      deletedIds.add(target)
    } else {
      deletedIdentities.add(
        composeWorktreeHostIdentity(target.executionHostId ?? undefined, target.id)
      )
    }
  }
  const worktrees = analysis.worktrees.filter(
    (worktree) =>
      !deletedIds.has(worktree.worktreeId) &&
      !deletedIdentities.has(
        composeWorktreeHostIdentity(worktree.executionHostId, worktree.worktreeId)
      )
  )
  if (worktrees.length === analysis.worktrees.length) {
    return analysis
  }
  const repoKey = (entry: { executionHostId?: string; repoId: string }): string =>
    JSON.stringify([entry.executionHostId, entry.repoId])
  const rowsByRepoKey = new Map<string, typeof worktrees>()
  for (const worktree of worktrees) {
    const key = repoKey(worktree)
    const repoRows = rowsByRepoKey.get(key) ?? []
    repoRows.push(worktree)
    rowsByRepoKey.set(key, repoRows)
  }
  const repos = analysis.repos.map((repo) => {
    const repoRows = rowsByRepoKey.get(repoKey(repo)) ?? []
    return {
      ...repo,
      worktreeCount: repoRows.length,
      scannedWorktreeCount: repoRows.filter((row) => row.status === 'ok').length,
      unavailableWorktreeCount: repoRows.filter((row) => row.status !== 'ok').length,
      totalSizeBytes: repoRows.reduce((sum, row) => sum + row.sizeBytes, 0),
      reclaimableBytes: repoRows.reduce((sum, row) => sum + row.reclaimableBytes, 0)
    }
  })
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

export function currentWorkspaceSpaceScopeKey(state: Partial<AppState>): string {
  if (!isWebClientLocation()) {
    return 'local'
  }
  const active = state.runtimeEnvironments?.[0] ?? getActiveWebEnvironmentOrNull()
  return active ? `${active.id}:${active.pairingRevision ?? active.createdAt}` : 'unpaired'
}

function scopeEnvironmentId(scopeKey: string | null | undefined): string | null {
  if (!scopeKey || scopeKey === 'local' || scopeKey === 'unpaired') {
    return null
  }
  const split = scopeKey.lastIndexOf(':')
  return split === -1 ? scopeKey : scopeKey.slice(0, split)
}

export function isWorkspaceSpaceOwnedByEnvironments(
  state: {
    workspaceSpaceScopeKey?: string | null
    workspaceSpaceAnalysis?: WorkspaceSpaceAnalysis | null
  },
  environmentIds: ReadonlySet<string>
): boolean {
  const scopeEnvId = scopeEnvironmentId(state.workspaceSpaceScopeKey)
  if (scopeEnvId !== null && isRemovedRuntimeEnvironmentId(scopeEnvId, environmentIds)) {
    return true
  }
  const analysis = state.workspaceSpaceAnalysis
  if (!analysis) {
    return false
  }
  return (
    analysis.repos.some((row) =>
      isRemovedRuntimeHostId(row.executionHostId ?? null, environmentIds)
    ) ||
    analysis.worktrees.some((row) =>
      isRemovedRuntimeHostId(row.executionHostId ?? null, environmentIds)
    )
  )
}

export {
  clearSupersededRetiredSpaceOwners,
  omitRemovedRuntimeHostsFromAnalysis,
  recordRetiredSpaceOwners,
  retireDesktopWorkspaceSpaceState,
  sanitizeDesktopWorkspaceSpaceAnalysis,
  sanitizeDesktopWorkspaceSpaceMeasurements
} from './workspace-space-desktop-sanitize'

export function emptyWorkspaceSpaceAnalysis(scannedAt: number): WorkspaceSpaceAnalysis {
  return {
    scannedAt,
    totalSizeBytes: 0,
    reclaimableBytes: 0,
    worktreeCount: 0,
    scannedWorktreeCount: 0,
    unavailableWorktreeCount: 0,
    repos: [],
    worktrees: []
  }
}

export function removeWorktreesFromWorkspaceSpaceState(
  state: AppState,
  worktreeTargets: readonly (string | WorktreeRemovalTarget)[]
): Partial<AppState> {
  const nextMeasurements = removeDeletedWorkspaceSpaceMeasurements(
    state.workspaceSpaceMeasurements,
    worktreeTargets
  )
  const nextAnalysis = state.workspaceSpaceAnalysis
    ? removeDeletedWorktreesFromAnalysis(state.workspaceSpaceAnalysis, worktreeTargets)
    : null
  // Removal/list refresh runs often; no-op must preserve identities to avoid waking all Space subscribers.
  if (
    nextMeasurements.length === state.workspaceSpaceMeasurements.length &&
    nextAnalysis === state.workspaceSpaceAnalysis
  ) {
    return state
  }
  return {
    workspaceSpaceAnalysis: nextAnalysis,
    workspaceSpaceMeasurements:
      nextMeasurements.length === state.workspaceSpaceMeasurements.length
        ? state.workspaceSpaceMeasurements
        : nextMeasurements
  }
}
