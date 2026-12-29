import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { Repo } from '#shared/repository/repo-types'
import type { ProjectExecutionRuntimeResolution } from '#shared/execution-host/project-execution-runtime'
import {
  type RuntimeWorktreeScanResult,
  scanLocalRepoWorktreesForResolution
} from './repo-worktree-resolution-scan'
import * as ScanCache from './runtime-worktree-scan-cache'
import {
  resolveWorktreeScanRuntime,
  runtimeWorktreeScanTtlMs,
  MAX_RUNTIME_SCAN_FAILURE_REUSE_MS
} from './runtime-worktree-scan-cache'
import { isWslMoveRepoHostOwned } from '../../../persistence/moving-wsl-projects/quiescence/wsl-move-scope-guard'
import { getLocalProjectWorktreeGitOptionsForRuntime } from '../../../workspaces/execution-host/project-runtime-git-options'
import {
  wslDistroForPath,
  blockedWslDistroForPath
} from '../../../wsl/filesystem/wsl-unc-access-gate'
import {
  peekWorktreeCatalog,
  readWorktreeCatalog,
  invalidateWorktreeCatalogForRepo,
  retireObsoleteWorktreeCatalogs
} from '../../../workspaces/catalog/repo-worktree-catalog-owner'
import {
  runtimeResultForObservation,
  runtimeWorktreeListingFor
} from './runtime-worktree-catalog-read'
import { areWorktreePathsEqual } from '../../../git/worktrees/catalog/worktree-path-comparison'
import {
  createLocalAdminFingerprintVerifier,
  skipsOversizedAdminProbe
} from './repo-worktree-admin-fingerprint'
import { isWorktreeAdminWatchLive } from './worktree-scan-admin-budget'
import { SUPERSEDED_SCAN_RESCANS } from '../../../workspaces/catalog/overtaken-scan-rerun'
import {
  needsWorktreeCatalogHygieneClaim,
  worktreeCatalogHygienePlan
} from '../../../workspaces/catalog/worktree-catalog-observation-hygiene'
import { withRepositoryGitCause } from '../../../git/repository-git-cause'
import type { Store } from '../../../persistence/loading-store/store'
import type { WorktreeCatalogObservation } from '../../../workspaces/catalog/repo-worktree-catalog-observation'
import {
  isUnavailableWorktreeCatalogRoot,
  UNAVAILABLE_ROOT_BACKOFF_BASE_MS,
  MAX_UNAVAILABLE_ROOT_BACKOFF_MS,
  MAX_UNAVAILABLE_ROOT_BACKOFF_EXPONENT
} from '../../../workspaces/catalog/worktree-catalog-scan-availability'
import type { GitWorktreeInfo } from '#shared/worktree/types'
import { listStoredWorktreeRowsForRepo } from './repo-worktree-row-resolution'

const WATCHED_LARGE_REPO_TTL_MS = 60_000
const scanIntervalMs = Number(process.env.ORCA_WORKTREE_SCAN_INTERVAL_MS)
const minimumScanIntervalMs =
  Number.isSafeInteger(scanIntervalMs) && scanIntervalMs > 0
    ? Math.min(scanIntervalMs, ScanCache.MAX_ADAPTIVE_RUNTIME_SCAN_TTL_MS)
    : 0

function listingFloorForHost(store: RuntimeStore | null, ttlMs: number): number {
  if (minimumScanIntervalMs <= ttlMs) {
    return 0
  }
  // A sort change can drop the resolved workspaces. Phone filters then need fresh Git rows,
  // so keep their normal verification schedule rather than treating reuse as confirmation.
  if (store?.getSettings().notifications?.notifyHiddenWorkspaces === false) {
    const ui = store.getUI?.()
    if (ui?.hideDefaultBranchWorkspace || ui?.hideDetachedHeadWorkspaces) {
      return 0
    }
  }
  return minimumScanIntervalMs
}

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
export type RepoWorktreeScansHost = {
  getStore(): RuntimeStore | null
  requireStore(): RuntimeStore
}
/** Each repo's Git worktree scan: what is known, how long it holds, and the back-off after failures. */
export class RepoWorktreeScans {
  constructor(private readonly host: RepoWorktreeScansHost) {}

  private get store(): RuntimeStore | null {
    return this.host.getStore()
  }

  private readonly failureBackoff = new Map<string, RepoScanFailureBackoff>()

  async list(
    repo: Repo,
    projectRuntimeByRepoId?: ReadonlyMap<string, ProjectExecutionRuntimeResolution>,
    options: { claimsHygiene?: boolean } = {}
  ): Promise<RuntimeWorktreeScanResult> {
    const { projectRuntime, runtimeKey, sshConnectionId } = ScanCache.resolveWorktreeScanRuntime(
      this.host.requireStore(),
      repo,
      projectRuntimeByRepoId
    )
    // Why: this process serves no SSH git, so an SSH repo answers from its stored rows. A moved
    // project's retained local row is its WSL host's now: still listed, never read with Git here.
    if (sshConnectionId || isWslMoveRepoHostOwned(repo)) {
      return { ok: false, worktrees: this.listStored(repo), storedRows: true }
    }
    return await this.readCatalog(repo, projectRuntime, runtimeKey, options.claimsHygiene === true)
  }

  /** Runtime readers accept the owner's observation for the scan TTL, then its admin-fingerprint verifier. */
  async readCatalog(
    repo: Repo,
    projectRuntime: ProjectExecutionRuntimeResolution | undefined,
    runtimeKey: string,
    claimsHygiene: boolean
  ): Promise<RuntimeWorktreeScanResult> {
    const gitOptions = getLocalProjectWorktreeGitOptionsForRuntime(repo, projectRuntime)
    // The admin reads below and the Git scan both boot a stopped distro; keep known rows until it runs.
    if (
      wslDistroForPath(repo.path, gitOptions.wslDistro) &&
      (await blockedWslDistroForPath(repo.path, gitOptions.wslDistro))
    ) {
      // Known rows only while nothing has invalidated them; otherwise last stored rows, as non-authoritative.
      const known = peekWorktreeCatalog(repo, runtimeKey)
      return known?.current
        ? runtimeResultForObservation(known.observation)
        : { ok: false, worktrees: this.listStored(repo), storedRows: true }
    }
    // Admission and the owner route must agree: a route replaced while the distro check ran is not read.
    const live = this.store
      ? resolveWorktreeScanRuntime(this.host.requireStore(), repo)
      : { runtimeKey, projectRuntime }
    if (
      live.runtimeKey !== runtimeKey ||
      getLocalProjectWorktreeGitOptionsForRuntime(repo, live.projectRuntime).wslDistro !==
        gitOptions.wslDistro
    ) {
      return { ok: false, worktrees: this.listStored(repo), storedRows: true }
    }
    const known = peekWorktreeCatalog(repo, runtimeKey)
    const now = Date.now()
    const activeBackoff = this.failureBackoff.get(repo.id)
    if (activeBackoff) {
      const routeChanged =
        activeBackoff.runtimeKey !== runtimeKey ||
        !areWorktreePathsEqual(activeBackoff.repoPath, repo.path)
      const newerSuccess =
        known?.current === true && known.observation.completedAt > activeBackoff.lastCompletedAt
      if (routeChanged || newerSuccess) {
        this.failureBackoff.delete(repo.id)
      } else if (now >= activeBackoff.lastCompletedAt && now < activeBackoff.backoffUntil) {
        return this.fallbackResult(repo, runtimeKey)
      }
    }
    // Preserve last known observation metrics across invalidations so giant repos keep their adaptive TTL.
    const ttlMs = runtimeWorktreeScanTtlMs(repo, known?.observation)
    const store = this.store
    const listingFloorMs = listingFloorForHost(store, ttlMs)
    // WSL execution cannot be described by local admin reads; a TTL at the ceiling could never reuse a probe.
    const adminVerifier = gitOptions.wslDistro
      ? undefined
      : createLocalAdminFingerprintVerifier(repo, known?.current ? known.observation : undefined)
    const extendIfWatched =
      adminVerifier &&
      listingFloorMs < WATCHED_LARGE_REPO_TTL_MS &&
      ttlMs < WATCHED_LARGE_REPO_TTL_MS &&
      !claimsHygiene &&
      known?.current &&
      !known.latestScanFailed &&
      skipsOversizedAdminProbe(known.observation)
    // The minimum staggered ceiling is 225s, so the watch lookup below replaces this check under 60s.
    const verifier =
      adminVerifier && (extendIfWatched || ttlMs < adminVerifier.ceilingMs)
        ? adminVerifier
        : undefined
    // A longer successful listing must not delay failure recovery.
    const successTtlMs =
      extendIfWatched && isWorktreeAdminWatchLive(repo.id) ? WATCHED_LARGE_REPO_TTL_MS : ttlMs
    const { observation, superseded } = await readWorktreeCatalog(
      repo,
      runtimeKey,
      {
        kind: 'runtime',
        maxAgeMs: Math.max(listingFloorMs, successTtlMs),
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
      return { ok: false, worktrees: this.listStored(repo), storedRows: true, overtaken: true }
    }
    if (observation.outcome.kind === 'failed') {
      if (!superseded) {
        this.recordFailure(repo, runtimeKey, observation, ttlMs)
      }
      return this.fallbackResult(repo, runtimeKey)
    }
    this.failureBackoff.delete(repo.id)
    const result = runtimeResultForObservation(observation)
    // Mutations kept overtaking scans: publish the rows as non-authoritative, never as current truth.
    return superseded ? { ...result, ok: false, overtaken: true } : result
  }

  private fallbackResult(repo: Repo, runtimeKey: string): RuntimeWorktreeScanResult {
    // Transient scan failures (e.g. git timeout) must not wipe known rows; keep current last-good or stored rows as non-authoritative.
    const fallback = peekWorktreeCatalog(repo, runtimeKey)
    if (fallback?.current) {
      const lastGood = runtimeResultForObservation(fallback.observation)
      return lastGood.ok ? { ok: false, worktrees: lastGood.worktrees } : lastGood
    }
    return { ok: false, worktrees: this.listStored(repo), storedRows: true }
  }

  private recordFailure(
    repo: Repo,
    runtimeKey: string,
    observation: WorktreeCatalogObservation,
    ttlMs: number
  ): void {
    if (observation.outcome.kind !== 'failed') {
      return
    }
    const prev = this.failureBackoff.get(repo.id)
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
    this.failureBackoff.set(repo.id, {
      runtimeKey,
      repoPath: repo.path,
      consecutiveFailures,
      lastCompletedAt: observation.completedAt,
      backoffUntil: observation.completedAt + backoffMs
    })
  }

  private listStored(repo: Repo): GitWorktreeInfo[] {
    return this.store ? listStoredWorktreeRowsForRepo(this.host.requireStore(), repo) : []
  }

  peekObservation(repo: Repo) {
    return this.store
      ? peekWorktreeCatalog(repo, ScanCache.resolveWorktreeScanRuntime(this.store, repo).runtimeKey)
      : null
  }

  cachedSuccess(repo: Repo, purpose: 'listing' | 'notification') {
    const known = this.peekObservation(repo)
    if (
      !known?.current ||
      (purpose === 'notification' && !ScanCache.isFreshForNotification(repo, known))
    ) {
      return undefined
    }
    const result = runtimeResultForObservation(known.observation)
    const listing = runtimeWorktreeListingFor(result) ?? result
    return listing.ok ? listing : undefined
  }

  /** The listing a client last saw for this repo, current or not, for path spelling. */
  peekListing(repo: Repo): RuntimeWorktreeScanResult | undefined {
    const known = this.peekObservation(repo)
    if (!known) {
      return undefined
    }
    const result = runtimeResultForObservation(known.observation)
    return runtimeWorktreeListingFor(result) ?? result
  }

  invalidate(repoId: string): void {
    this.failureBackoff.delete(repoId)
    invalidateWorktreeCatalogForRepo(repoId)
    this.pruneUnregistered()
  }

  pruneUnregistered(): void {
    retireObsoleteWorktreeCatalogs()
    if (this.store && this.failureBackoff.size > 0) {
      const liveIds = new Set(this.store.getRepos().map((repo) => repo.id))
      for (const repoId of this.failureBackoff.keys()) {
        if (!liveIds.has(repoId)) {
          this.failureBackoff.delete(repoId)
        }
      }
    }
  }
}
