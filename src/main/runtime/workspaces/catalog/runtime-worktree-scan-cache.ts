import type { Repo } from '../../../../shared/repository/repo-types'
import { isAgentScratchRepoRootPath } from '../../../../shared/worktree/visibility/agent-scratch-worktrees'
import {
  getRepoRoutingConnectionId,
  getRepoSshConnectionId
} from '../../../../shared/execution-host/execution-host'
import type { ProjectExecutionRuntimeResolution } from '../../../../shared/execution-host/project-execution-runtime'
import {
  resolveLocalProjectRuntimeForRepo,
  type ProjectRuntimeResolutionStore
} from '../../../workspaces/execution-host/local-project-runtime-resolution'

import type { WorktreeCatalogObservation } from '../../../workspaces/catalog/repo-worktree-catalog-observation'
import {
  isUnchangedPerAdminWatch,
  WORKTREE_SCAN_ADMIN_RECONCILE_INTERVAL_MS
} from './worktree-scan-admin-budget'

const WORKTREE_SCAN_CACHE_TTL_MS = 30_000
const WORKTREE_SCAN_AGENT_SCRATCH_TTL_MS = 5 * 60_000
// Cap scan duty cycle and renderer payload churn on giant repos without slowing small repos or
// delaying explicit invalidations on Orca worktree mutations.
const SLOW_SCAN_DUTY_MULTIPLIER = 4
const LARGE_REPO_MS_PER_WORKTREE = 20
export const MAX_ADAPTIVE_DESKTOP_SCAN_TTL_MS = 60_000
export const MAX_ADAPTIVE_RUNTIME_SCAN_TTL_MS = WORKTREE_SCAN_ADMIN_RECONCILE_INTERVAL_MS
// A failed scan is retried sooner than good rows expire, so one bad scan of a giant repo cannot hide
// recovery for the whole success window.
export const MAX_RUNTIME_SCAN_FAILURE_REUSE_MS = 120_000

export function adaptiveWorktreeScanTtlMs(
  baseTtlMs: number,
  observation:
    | Pick<WorktreeCatalogObservation, 'startedAt' | 'completedAt' | 'outcome'>
    | undefined,
  maxTtlMs: number
): number {
  if (!observation) {
    return baseTtlMs
  }
  const durationMs = Math.max(0, observation.completedAt - observation.startedAt)
  const worktreeCount =
    observation.outcome.kind === 'rows' ? observation.outcome.worktrees.length : 0
  const adaptiveMs = Math.max(
    durationMs * SLOW_SCAN_DUTY_MULTIPLIER,
    worktreeCount * LARGE_REPO_MS_PER_WORKTREE
  )
  return Math.max(baseTtlMs, Math.min(adaptiveMs, maxTtlMs))
}

export function resolveWorktreeScanRuntime(
  store: ProjectRuntimeResolutionStore,
  repo: Repo,
  projectRuntimeByRepoId?: ReadonlyMap<string, ProjectExecutionRuntimeResolution>
) {
  const sshConnectionId = getRepoSshConnectionId(repo)
  const projectRuntime = projectRuntimeByRepoId
    ? projectRuntimeByRepoId.get(repo.id)
    : !sshConnectionId
      ? resolveLocalProjectRuntimeForRepo(store, repo)
      : undefined
  const runtimeKey = projectRuntime
    ? projectRuntime.status === 'resolved'
      ? projectRuntime.runtime.cacheKey
      : projectRuntime.repair.cacheKey
    : sshConnectionId
      ? `ssh:${sshConnectionId}`
      : 'local:default'
  return { projectRuntime, runtimeKey, sshConnectionId }
}

export function resolveWorktreeScanCacheTtlMs(
  repo: Pick<Repo, 'path' | 'connectionId' | 'executionHostId'>
): number {
  return !getRepoRoutingConnectionId(repo) && isAgentScratchRepoRootPath(repo.path)
    ? WORKTREE_SCAN_AGENT_SCRATCH_TTL_MS
    : WORKTREE_SCAN_CACHE_TTL_MS
}

export function runtimeWorktreeScanTtlMs(
  repo: Repo,
  observation: WorktreeCatalogObservation | undefined
): number {
  return adaptiveWorktreeScanTtlMs(
    resolveWorktreeScanCacheTtlMs(repo),
    observation,
    MAX_ADAPTIVE_RUNTIME_SCAN_TTL_MS
  )
}

// Last-known rows keep a listing useful after a failed scan but cannot justify dropping an alert.
export function isFreshForNotification(
  repo: Repo,
  known: { observation: WorktreeCatalogObservation; latestScanFailed: boolean }
): boolean {
  return (
    !known.latestScanFailed &&
    (isUnchangedPerAdminWatch(repo.id, known.observation) ||
      Date.now() - known.observation.confirmedAt <=
        runtimeWorktreeScanTtlMs(repo, known.observation))
  )
}
