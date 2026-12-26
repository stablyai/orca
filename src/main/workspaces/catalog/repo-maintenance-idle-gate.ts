import { normalizeRuntimePathForComparison } from '../../../shared/file-access/cross-platform-path'
import { parseWslUncPath } from '../../../shared/file-access/wsl-paths'
import { splitWorktreeIdForFilesystem } from '../../../shared/worktree/id'
import {
  getCanonicalRepoKey,
  peekCanonicalRepoKey
} from '../../git/repositories/canonical-repo-key'
import {
  disposeLocalRepoRefMaintenance,
  postponeRepoRefMaintenance,
  setRepoMaintenanceActivityProbe
} from '../../git/refs/maintenance/local-repo-ref-maintenance'
import { setHeldLockIndexPolicy } from '../../git/refs/maintenance/repo-pack-index-held-lock-policy'
import { setRepoPackRepackPolicy } from '../../git/refs/maintenance/repo-pack-repack-policy'
import { reportGitPackIndexHeldLock } from '../../telemetry/git-pack-index-telemetry'
import { reportGitPackRepack } from '../../telemetry/git-repack-telemetry'
import { hasWorktreeRemovalsInFlight } from '../removal/execution/worktree-removal-coordinator'
import { hasPendingWorktreeCreatePreparations } from '../creation/preparation/worktree-create-preparation'
import { hasPendingWorktreeRemovals } from '../removal/worktree-removal-table'

// pack-refs shares a ref lock with worktree deletion; defer while user work is active.
export type RepoMaintenanceIdleInputs = {
  isOnBatteryPower?: () => boolean
  subscribeBattery?: (listener: () => void) => () => void
  isQuitting: () => boolean
  getWorkingAgentCount: () => number
  /** Active non-monitoring local/WSL agent worktree IDs (undefined means unscoped -> blocks all local repos). */
  getActiveAgentWorktreeIds?: () => readonly (string | undefined)[]
  /** Indexed repo lookup by ID so per-repo scoping avoids full repo-list scans. */
  getRepoPathById?: (repoId: string) => string | undefined
  isShallowRepackEnabled?: () => boolean
  isPackIndexDuringMaintenanceEnabled?: () => boolean
}

function isSameOrNestedPath(candidate: string, ancestor: string): boolean {
  if (!candidate || !ancestor) {
    return false
  }
  return candidate === ancestor || candidate.startsWith(`${ancestor}/`)
}

function extractCommonDirFromRepoKey(repoKey: string): string | null {
  const separator = repoKey.indexOf('::')
  if (separator === -1) {
    return null
  }
  const commonDir = repoKey.slice(separator + 2)
  return commonDir.length > 0 ? commonDir : null
}

/** True when any active non-monitoring agent belongs to `targetRepoPath` / `targetRepoKey` (or has unknown scope). */
export function hasActiveMaintenanceAgentForRepo(
  targetRepoPath: string,
  targetRepoKey: string,
  activeWorktreeIds: readonly (string | undefined)[],
  getRepoPathById?: (repoId: string) => string | undefined,
  peekOwnerRepoKey?: (repoPath: string) => string | undefined
): boolean {
  if (activeWorktreeIds.length === 0) {
    return false
  }
  const normTargetRepo = normalizeRuntimePathForComparison(targetRepoPath)
  const rawCommonDir = extractCommonDirFromRepoKey(targetRepoKey)
  const normCommonDir = rawCommonDir ? normalizeRuntimePathForComparison(rawCommonDir) : null
  for (const worktreeId of activeWorktreeIds) {
    if (!worktreeId) {
      return true
    }
    const parsed = splitWorktreeIdForFilesystem(worktreeId)
    if (!parsed || !parsed.worktreePath) {
      return true
    }
    const normWt = normalizeRuntimePathForComparison(parsed.worktreePath)
    if (isSameOrNestedPath(normWt, normTargetRepo) || isSameOrNestedPath(normTargetRepo, normWt)) {
      return true
    }
    if (!getRepoPathById) {
      return true
    }
    const ownerRepoPath = getRepoPathById(parsed.repoId)
    if (peekOwnerRepoKey && normCommonDir !== null) {
      const ownerKey = peekOwnerRepoKey(ownerRepoPath ?? parsed.worktreePath)
      if (!ownerKey) {
        // Canonical identity not warmed yet (e.g. a linked worktree registered separately from its main checkout); fail safe until cached.
        return true
      }
      const ownerCommonDir = extractCommonDirFromRepoKey(ownerKey)
      if (ownerCommonDir && normalizeRuntimePathForComparison(ownerCommonDir) === normCommonDir) {
        return true
      }
    }
    if (!ownerRepoPath) {
      continue
    }
    const normOwner = normalizeRuntimePathForComparison(ownerRepoPath)
    if (
      isSameOrNestedPath(normOwner, normTargetRepo) ||
      isSameOrNestedPath(normTargetRepo, normOwner) ||
      (normCommonDir !== null && isSameOrNestedPath(normCommonDir, normOwner))
    ) {
      return true
    }
  }
  return false
}

function peekOrWarmCanonicalRepoKey(repoPath: string): string | undefined {
  const wslDistro = parseWslUncPath(repoPath)?.distro
  const options = wslDistro ? { wslDistro } : {}
  const cached = peekCanonicalRepoKey(repoPath, options)
  if (cached !== undefined) {
    return cached
  }
  void getCanonicalRepoKey(repoPath, { ...options, admissionTier: 'background' }).catch(() => {})
  return undefined
}

export function installRepoMaintenanceIdleGate(
  inputs: RepoMaintenanceIdleInputs
): () => Promise<void> {
  const isOnBatteryPower = (): boolean => {
    try {
      return inputs.isOnBatteryPower?.() ?? false
    } catch {
      // An unavailable power API is not evidence of battery use.
      return false
    }
  }
  // Allow multi-pack-index writes and severe geometric repacks while agents work (still gated on quit, battery, and worktree mutations).
  const isPackIndexBusy = (): boolean =>
    inputs.isQuitting() ||
    hasPendingWorktreeCreatePreparations() ||
    hasWorktreeRemovalsInFlight() ||
    hasPendingWorktreeRemovals() ||
    isOnBatteryPower()
  const hasScopedAgents = Boolean(inputs.getActiveAgentWorktreeIds)
  setRepoMaintenanceActivityProbe(
    // When per-repo agent scoping is wired, the app-wide gate defers only on hard activity; each repo checks its own active agents.
    hasScopedAgents
      ? isPackIndexBusy
      : () => isPackIndexBusy() || inputs.getWorkingAgentCount() > 0,
    isPackIndexBusy,
    hasScopedAgents
      ? (repoPath, repoKey) =>
          hasActiveMaintenanceAgentForRepo(
            repoPath,
            repoKey,
            inputs.getActiveAgentWorktreeIds?.() ?? [],
            inputs.getRepoPathById,
            peekOrWarmCanonicalRepoKey
          )
      : null
  )
  setRepoPackRepackPolicy({
    isShallowRepackEnabled: () => inputs.isShallowRepackEnabled?.() ?? false,
    reportAttempt: reportGitPackRepack
  })
  setHeldLockIndexPolicy({
    isEnabled: () => inputs.isPackIndexDuringMaintenanceEnabled?.() ?? false,
    reportAttempt: reportGitPackIndexHeldLock
  })
  // Postpone future packs; killing one in flight can strand a ref lock.
  const onBattery = (): void => {
    postponeRepoRefMaintenance()
  }
  const unsubscribe = inputs.subscribeBattery?.(onBattery)
  return () => {
    unsubscribe?.()
    // Stop armed timers before removing the activity probe.
    const stopped = disposeLocalRepoRefMaintenance()
    setRepoMaintenanceActivityProbe(null)
    setRepoPackRepackPolicy(null)
    setHeldLockIndexPolicy(null)
    return stopped
  }
}
