import { RuntimeWorkspaceCatalog } from './workspace-catalog'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { ProjectExecutionRuntimeResolution } from '../../../../shared/execution-host/project-execution-runtime'
import {
  adaptiveWorktreeScanTtlMs,
  MAX_ADAPTIVE_RUNTIME_SCAN_TTL_MS,
  resolveWorktreeScanCacheTtlMs,
  resolveWorktreeScanRuntime
} from './runtime-worktree-scan-cache'
import { getLocalProjectWorktreeGitOptionsForRuntime } from '../../../workspaces/execution-host/project-runtime-git-options'
import { createLocalAdminFingerprintVerifier } from './repo-worktree-admin-fingerprint'
import type { RuntimeWorktreeScanResult } from './repo-worktree-resolution-scan'
import { scanLocalRepoWorktreesForResolution } from './repo-worktree-resolution-scan'
import type { GitWorktreeInfo } from '../../../../shared/worktree/types'
import { listStoredWorktreeRowsForRepo } from './repo-worktree-row-resolution'
import type { ResolvedWorktree } from './runtime-worktree-path-identity'
import { getRepoSshConnectionId } from '../../../../shared/execution-host/execution-host'
import {
  blockedWslDistroForPath,
  wslDistroForPath
} from '../../../wsl/filesystem/wsl-unc-access-gate'
import {
  invalidateWorktreeCatalogForRepo,
  peekWorktreeCatalog,
  readWorktreeCatalog
} from '../../../workspaces/catalog/repo-worktree-catalog-owner'
import {
  runtimeResultForObservation,
  withRuntimeWorktreeInventory
} from './runtime-worktree-catalog-read'
import {
  needsWorktreeCatalogHygieneClaim,
  worktreeCatalogHygienePlan
} from '../../../ipc/worktrees/listing/worktree-catalog-observation-hygiene'
import type { Store } from '../../../persistence/loading-store/store'
import { SUPERSEDED_SCAN_RESCANS } from '../../../ipc/worktrees/listing/overtaken-scan-rerun'

export abstract class RuntimeWorkspaceRepoScanRefresh extends RuntimeWorkspaceCatalog {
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
      return withRuntimeWorktreeInventory(
        known?.current
          ? runtimeResultForObservation(known.observation)
          : { ok: false, worktrees: this.listStoredWorktreesForResolution(repo) },
        'unobserved'
      )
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
      return { ok: false, worktrees: this.listStoredWorktreesForResolution(repo) }
    }
    const known = peekWorktreeCatalog(repo, runtimeKey)
    // Preserve last known observation metrics across invalidations so giant repos keep their adaptive TTL.
    const ttlMs = adaptiveWorktreeScanTtlMs(
      resolveWorktreeScanCacheTtlMs(repo),
      known?.observation,
      MAX_ADAPTIVE_RUNTIME_SCAN_TTL_MS
    )
    // WSL execution cannot be described by local admin reads; a TTL at the ceiling could never reuse a probe.
    const adminVerifier = gitOptions.wslDistro
      ? undefined
      : createLocalAdminFingerprintVerifier(repo)
    const verifier = adminVerifier && ttlMs < adminVerifier.ceilingMs ? adminVerifier : undefined
    const store = this.store
    const { observation, superseded, unverifiedReuse } = await readWorktreeCatalog(
      repo,
      runtimeKey,
      {
        kind: 'runtime',
        maxAgeMs: ttlMs,
        reusesFailure: true,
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
      return { ok: false, worktrees: this.listStoredWorktreesForResolution(repo) }
    }
    if (observation.outcome.kind === 'failed') {
      // Transient scan failures (e.g. git timeout) must not wipe known rows; keep current last-good or stored rows as non-authoritative.
      const fallback = peekWorktreeCatalog(repo, runtimeKey)
      if (fallback?.current) {
        const lastGood = runtimeResultForObservation(fallback.observation)
        return withRuntimeWorktreeInventory(
          lastGood.ok ? { ok: false, worktrees: lastGood.worktrees } : lastGood,
          'failed'
        )
      }
      return withRuntimeWorktreeInventory(
        { ok: false, worktrees: this.listStoredWorktreesForResolution(repo) },
        'failed'
      )
    }
    const result = runtimeResultForObservation(observation)
    // Mutations kept overtaking scans: publish the rows as non-authoritative, never as current truth.
    return withRuntimeWorktreeInventory(
      superseded && result.ok ? { ok: false, worktrees: result.worktrees } : result,
      superseded ? 'unobserved' : unverifiedReuse ? 'timed-out-cached' : 'current'
    )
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

  invalidateWorktreeScanCacheForRepo(repoId: string): void {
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
    this.notifier?.worktreesChanged(repoId, { oldWorktreeId, newWorktreeId })
    // Mirror notifyBranchRenamed so in-process onClientEvent listeners also see the rename.
    this.emitClientEvent({ type: 'worktreesChanged', repoId })
  }

  notifyFolderWorkspaceChanged(): void {
    this.invalidateResolvedWorktreeCache()
    this.notifyReposChanged()
  }
}
import { withRepositoryGitCause } from '../../../git/repository-git-cause'
