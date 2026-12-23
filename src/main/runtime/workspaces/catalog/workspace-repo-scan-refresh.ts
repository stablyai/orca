import { RuntimeWorkspaceCatalog } from './workspace-catalog'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { ProjectExecutionRuntimeResolution } from '../../../../shared/execution-host/project-execution-runtime'
import {
  MAX_RUNTIME_SCAN_FAILURE_REUSE_MS,
  runtimeWorktreeScanTtlMs,
  resolveWorktreeScanRuntime
} from './runtime-worktree-scan-cache'
import { getLocalProjectWorktreeGitOptionsForRuntime } from '../../../workspaces/execution-host/project-runtime-git-options'
import { createLocalAdminFingerprintVerifier } from './repo-worktree-admin-fingerprint'
import type { RuntimeWorktreeScanResult } from './repo-worktree-resolution-scan'
import { scanLocalRepoWorktreesForResolution } from './repo-worktree-resolution-scan'
import type { GitWorktreeInfo } from '../../../../shared/worktree/types'
import { listStoredWorktreeRowsForRepo } from './repo-worktree-row-resolution'
import type { ResolvedWorktree } from './runtime-worktree-path-identity'
import {
  getRepoSshConnectionId,
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import type { ScopedWorktreeReads } from './scoped-worktree-row-resolution'
import { WORKSPACE_SELECTOR_NOT_FOUND } from './workspace-selector-candidates'
import { outdateRowsMissingCheckout } from './missed-checkout-refresh'
import {
  blockedWslDistroForPath,
  wslDistroForPath
} from '../../../wsl/filesystem/wsl-unc-access-gate'
import {
  invalidateWorktreeCatalogForRepo,
  markWorktreeCatalogRefreshAnnounced,
  peekWorktreeCatalog,
  readWorktreeCatalog
} from '../../../workspaces/catalog/repo-worktree-catalog-owner'
import type { WorktreeCatalogObservation } from '../../../workspaces/catalog/repo-worktree-catalog-observation'
import {
  isUnavailableWorktreeCatalogRoot,
  MAX_UNAVAILABLE_ROOT_BACKOFF_EXPONENT,
  MAX_UNAVAILABLE_ROOT_BACKOFF_MS,
  UNAVAILABLE_ROOT_BACKOFF_BASE_MS
} from '../../../workspaces/catalog/worktree-catalog-scan-availability'
import { areWorktreePathsEqual } from '../../../git/worktrees/catalog/worktree-path-comparison'
import { withRepositoryGitCause } from '../../../git/repository-git-cause'
import { runtimeResultForObservation } from './runtime-worktree-catalog-read'
import {
  needsWorktreeCatalogHygieneClaim,
  worktreeCatalogHygienePlan
} from '../../../ipc/worktrees/listing/worktree-catalog-observation-hygiene'
import type { Store } from '../../../persistence/loading-store/store'
import { SUPERSEDED_SCAN_RESCANS } from '../../../ipc/worktrees/listing/overtaken-scan-rerun'
import { parsePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'

const TRANSIENT_FAILURE_BACKOFF_MIN_MS = 30_000
const FAILURE_BACKOFF_DURATION_MULTIPLIER = 4
const MAX_FAILURE_BACKOFF_MS = MAX_UNAVAILABLE_ROOT_BACKOFF_MS
const MAX_FAILURE_BACKOFF_EXPONENT = MAX_UNAVAILABLE_ROOT_BACKOFF_EXPONENT

type RepoScanFailureBackoff = {
  runtimeKey: string
  repoPath: string
  consecutiveFailures: number
  lastCompletedAt: number
  backoffUntil: number
}

export abstract class RuntimeWorkspaceRepoScanRefresh extends RuntimeWorkspaceCatalog {
  private readonly repoScanFailureBackoff = new Map<string, RepoScanFailureBackoff>()

  /** Runtime readers accept the owner's observation for the scan TTL, then its admin-fingerprint verifier. */
  protected async readRepoWorktreeCatalog(
    repo: Repo,
    projectRuntime: ProjectExecutionRuntimeResolution | undefined,
    runtimeKey: string,
    claimsHygiene: boolean
  ): Promise<RuntimeWorktreeScanResult> {
    const gitOptions = getLocalProjectWorktreeGitOptionsForRuntime(repo, projectRuntime)
    // E9: the admin reads below and the Git scan both boot a stopped distro; keep known rows until it runs.
    if (
      wslDistroForPath(repo.path, gitOptions.wslDistro) &&
      (await blockedWslDistroForPath(repo.path, gitOptions.wslDistro))
    ) {
      // Known rows only while nothing has invalidated them; otherwise last stored rows, as non-authoritative.
      const known = peekWorktreeCatalog(repo, runtimeKey)
      return known?.current
        ? runtimeResultForObservation(known.observation)
        : { ok: false, worktrees: this.listStoredWorktreesForResolution(repo), storedRows: true }
    }
    // Admission and the owner route must agree: a route replaced while the distro check ran is not read.
    const live = this.store
      ? resolveWorktreeScanRuntime(this.requireStore(), repo)
      : { runtimeKey, projectRuntime }
    if (
      live.runtimeKey !== runtimeKey ||
      getLocalProjectWorktreeGitOptionsForRuntime(repo, live.projectRuntime).wslDistro !==
        gitOptions.wslDistro
    ) {
      return { ok: false, worktrees: this.listStoredWorktreesForResolution(repo), storedRows: true }
    }
    const known = peekWorktreeCatalog(repo, runtimeKey)
    const now = Date.now()
    const activeBackoff = this.repoScanFailureBackoff.get(repo.id)
    if (activeBackoff) {
      const routeChanged =
        activeBackoff.runtimeKey !== runtimeKey ||
        !areWorktreePathsEqual(activeBackoff.repoPath, repo.path)
      const newerSuccess =
        known?.current === true && known.observation.completedAt > activeBackoff.lastCompletedAt
      if (routeChanged || newerSuccess) {
        this.repoScanFailureBackoff.delete(repo.id)
      } else if (now >= activeBackoff.lastCompletedAt && now < activeBackoff.backoffUntil) {
        return this.fallbackWorktreeCatalogResult(repo, runtimeKey)
      }
    }
    // Preserve last known observation metrics across invalidations so giant repos keep their adaptive TTL.
    const ttlMs = runtimeWorktreeScanTtlMs(repo, known?.observation)
    // WSL execution cannot be described by local admin reads; a TTL at the ceiling could never reuse a probe.
    const adminVerifier = gitOptions.wslDistro
      ? undefined
      : createLocalAdminFingerprintVerifier(repo, known?.current ? known.observation : undefined)
    const verifier = adminVerifier && ttlMs < adminVerifier.ceilingMs ? adminVerifier : undefined
    const store = this.store
    const { observation, superseded } = await readWorktreeCatalog(
      repo,
      runtimeKey,
      {
        kind: 'runtime',
        maxAgeMs: ttlMs,
        reusesFailure: true,
        failureMaxAgeMs: Math.min(ttlMs, MAX_RUNTIME_SCAN_FAILURE_REUSE_MS),
        // Readers that joined an overtaken scan follow current truth, within the detected listing's bound.
        overtakenFlights: SUPERSEDED_SCAN_RESCANS + 1,
        ...(verifier ? { verifier } : {}),
        ...(claimsHygiene ? { needsHygieneClaim: needsWorktreeCatalogHygieneClaim(repo) } : {})
      },
      {
        scan: async () => {
          const scan = await withRepositoryGitCause(
            repo.path,
            gitOptions,
            { family: 'catalog', reason: 'runtime-catalog', cache: 'refresh' },
            () => scanLocalRepoWorktreesForResolution(repo.path, gitOptions)
          )
          if (scan.ok) {
            return { kind: 'rows', worktrees: scan.worktrees }
          }
          // Publish Git's own error, as a desktop-started flight does; joined readers classify it.
          return scan.trueEmpty
            ? { kind: 'true-empty' }
            : {
                kind: 'failed',
                error: scan.error ?? new Error(`worktree list failed for ${repo.path}`)
              }
        },
        ...(store
          ? worktreeCatalogHygienePlan(store as unknown as Store, repo, gitOptions, claimsHygiene)
          : {})
      }
    )
    if (!observation) {
      return { ok: false, worktrees: this.listStoredWorktreesForResolution(repo), storedRows: true }
    }
    if (observation.outcome.kind === 'failed') {
      if (!superseded) {
        this.recordRepoScanFailure(repo, runtimeKey, observation, ttlMs)
      }
      return this.fallbackWorktreeCatalogResult(repo, runtimeKey)
    }
    this.repoScanFailureBackoff.delete(repo.id)
    const result = runtimeResultForObservation(observation)
    // Mutations kept overtaking scans: publish the rows as non-authoritative, never as current truth.
    return superseded && result.ok ? { ok: false, worktrees: result.worktrees } : result
  }

  private fallbackWorktreeCatalogResult(repo: Repo, runtimeKey: string): RuntimeWorktreeScanResult {
    // Transient scan failures (e.g. git timeout) must not wipe known rows; keep current last-good or stored rows as non-authoritative.
    const fallback = peekWorktreeCatalog(repo, runtimeKey)
    if (fallback?.current) {
      const lastGood = runtimeResultForObservation(fallback.observation)
      return lastGood.ok ? { ok: false, worktrees: lastGood.worktrees } : lastGood
    }
    return { ok: false, worktrees: this.listStoredWorktreesForResolution(repo), storedRows: true }
  }

  private recordRepoScanFailure(
    repo: Repo,
    runtimeKey: string,
    observation: WorktreeCatalogObservation,
    ttlMs: number
  ): void {
    if (observation.outcome.kind !== 'failed') {
      return
    }
    const prev = this.repoScanFailureBackoff.get(repo.id)
    const sameRoute =
      prev !== undefined &&
      prev.runtimeKey === runtimeKey &&
      areWorktreePathsEqual(prev.repoPath, repo.path)
    if (sameRoute && prev.lastCompletedAt === observation.completedAt) {
      return
    }
    const consecutiveFailures = sameRoute ? prev.consecutiveFailures + 1 : 1
    const multiplier = 2 ** Math.min(consecutiveFailures - 1, MAX_FAILURE_BACKOFF_EXPONENT)
    const unavailable = isUnavailableWorktreeCatalogRoot(observation.outcome.error)
    const durationMs = Math.max(0, observation.completedAt - observation.startedAt)
    const baseMs = unavailable
      ? UNAVAILABLE_ROOT_BACKOFF_BASE_MS
      : Math.max(
          ttlMs,
          durationMs * FAILURE_BACKOFF_DURATION_MULTIPLIER,
          TRANSIENT_FAILURE_BACKOFF_MIN_MS
        )
    const backoffMs = Math.min(MAX_FAILURE_BACKOFF_MS, baseMs * multiplier)
    this.repoScanFailureBackoff.set(repo.id, {
      runtimeKey,
      repoPath: repo.path,
      consecutiveFailures,
      lastCompletedAt: observation.completedAt,
      backoffUntil: observation.completedAt + backoffMs
    })
  }

  protected listStoredWorktreesForResolution(repo: Repo): GitWorktreeInfo[] {
    return this.store ? listStoredWorktreeRowsForRepo(this.requireStore(), repo) : []
  }

  protected async getResolvedWorktreeMap(): Promise<Map<string, ResolvedWorktree>> {
    return new Map((await this.listResolvedWorktrees()).map((worktree) => [worktree.id, worktree]))
  }

  invalidateResolvedWorktreeCache(): void {
    this.resolvedWorktrees.invalidateResolved()
  }

  protected override pruneUnregisteredWorktreeScans(): void {
    super.pruneUnregisteredWorktreeScans()
    if (this.store && this.repoScanFailureBackoff.size > 0) {
      const liveIds = new Set(this.store.getRepos().map((repo) => repo.id))
      for (const repoId of this.repoScanFailureBackoff.keys()) {
        if (!liveIds.has(repoId)) {
          this.repoScanFailureBackoff.delete(repoId)
        }
      }
    }
  }

  invalidateWorktreeScanCacheForRepo(repoId: string): void {
    this.repoScanFailureBackoff.delete(repoId)
    invalidateWorktreeCatalogForRepo(repoId)
    this.pruneUnregisteredWorktreeScans()
  }

  invalidateWorktreeCatalog(repoId: string): void {
    this.invalidateResolvedWorktreeCache()
    this.invalidateWorktreeScanCacheForRepo(repoId)
  }

  protected invalidateSshWorktreeScanCacheInternal(targetId: string): void {
    // SSH repos answer from stored rows and own no Git observation here; only projections go stale.
    const repos = this.store?.getRepos() ?? []
    if (repos.some((repo) => getRepoSshConnectionId(repo) === targetId)) {
      this.resolvedWorktrees.invalidateResolved()
    }
  }

  /** Invalidate the worktree cache and tell the renderer to re-list after an out-of-band branch change so the new name surfaces immediately. */
  notifyBranchRenamed(repoId: string): void {
    this.invalidateResolvedWorktreeCache()
    this.invalidateWorktreeScanCacheForRepo(repoId)
    this.notifyWorktreesChanged(repoId)
  }

  /** Like {@link notifyBranchRenamed} but carries old->new worktree id so the renderer re-keys instead of treating the id change as a deletion. */
  notifyWorktreeFolderRenamed(repoId: string, oldWorktreeId: string, newWorktreeId: string): void {
    this.clientSessionTabSelections.migrateWorktree(oldWorktreeId, newWorktreeId)
    this.invalidateResolvedWorktreeCache()
    this.invalidateWorktreeScanCacheForRepo(repoId)
    const desktop = this.notifier ?? this.catalogDesktopSink
    desktop?.worktreesChanged(repoId, { oldWorktreeId, newWorktreeId })
    markWorktreeCatalogRefreshAnnounced(repoId)
    // Mirror notifyBranchRenamed so in-process onClientEvent listeners also see the rename.
    this.emitClientEvent({ type: 'worktreesChanged', repoId })
  }

  /** A located folder's panes whose start failed start there before the re-keyed view attaches. */
  protected startFailedPanesOf(newWorktreeId: string): void {
    for (const [paneKey] of this.paneStartStatuses.entries()) {
      const pane = parsePaneKey(paneKey)
      if (!pane) {
        continue
      }
      const target = { worktreeId: newWorktreeId, tabId: pane.tabId, leafId: pane.leafId }
      const bound = this.storedPaneBinding(target)
      if (
        bound !== null &&
        this.paneStartStatuses.peekBoundTo(paneKey, bound)?.status === 'failed'
      ) {
        void this.ensureRestoredPaneStarted(target, { byLayoutCommand: true }).catch(() => {})
      }
    }
  }

  notifyFolderWorkspaceChanged(): void {
    this.invalidateResolvedWorktreeCache()
    this.notifyReposChanged()
  }

  protected override async resolveGitWorktreeSelector(
    selector: string,
    requiredHostId?: ExecutionHostId,
    reads?: ScopedWorktreeReads
  ): Promise<ResolvedWorktree> {
    try {
      return await super.resolveGitWorktreeSelector(selector, requiredHostId, reads)
    } catch (error) {
      if (!(error instanceof Error && error.message === WORKSPACE_SELECTOR_NOT_FOUND)) {
        throw error
      }
      const worktreeId = await outdateRowsMissingCheckout({
        selector,
        requiredHostId,
        repos: this.store?.getRepos() ?? [],
        peek: (repo) => this.peekRepoWorktreeObservation(repo),
        onOutdated: () => this.invalidateResolvedWorktreeCache()
      })
      // Read only the owning repo, without `reads`, whose rows predate the refresh.
      const found =
        worktreeId &&
        (await this.resolveExplicitWorktreeIdScoped(worktreeId, LOCAL_EXECUTION_HOST_ID))
      if (!found) {
        throw error
      }
      return found
    }
  }
}
