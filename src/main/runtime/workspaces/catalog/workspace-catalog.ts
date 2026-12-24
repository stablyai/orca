import { getIndexedCatalogWorktreeIds } from '../../../persistence/loading-store/worktree-metadata/worktree-meta-structure-index'
import { OrcaRuntimeWithReadKittyFile } from '../../files/paths/orca-runtime-read-kitty-file'
import type { RuntimeWorkspaceRepoScanRefresh } from './workspace-repo-scan-refresh'
import type { ResolvedWorktree } from './runtime-worktree-path-identity'
import { splitWorktreeIdForFilesystem } from '../../../../shared/worktree/id'
import { isPathInsideOrEqual } from '../../../../shared/file-access/cross-platform-path'
import type { ResolvedWorktreeSnapshot } from './runtime-resolved-worktree-cache'
import { createRepoRowExecutionHostLookup } from '../../../../shared/execution-host/worktree-execution-host-resolution'

import { getWorktreeScanMutationRevision } from '../../../workspaces/catalog/local-worktree-scan-generation'
import { resolveLocalProjectRuntimesForRepos } from '../../../workspaces/execution-host/local-project-runtime-resolution'
import {
  resolveRepoWorktreeRows,
  worktreeRowMemoRepoKey,
  type RepoWorktreeRow,
  type RepoWorktreeRowDeps
} from './repo-worktree-row-resolution'
import { WorktreeRowProjectionMemo } from './worktree-row-projection-memo'
import {
  resolveScopedWorktreeIdRow,
  type ScopedWorktreeReads
} from './scoped-worktree-row-resolution'
import {
  joinResolvedWorktreeScans,
  platformsByRepoId,
  scanResolvedWorktreeRepos,
  type ResolvedWorktreeRepoScans,
  type ResolvedWorktreeScanJoin
} from './resolved-worktree-scan-join'
import { projectResolvedWorktreeLineage } from '../../../../shared/worktree/lineage/resolved-worktree-lineage'
import {
  listRuntimeFolderWorkspaces,
  projectRuntimeFolderWorkspaces
} from './runtime-worktree-filesystem'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { Repo } from '../../../../shared/repository/repo-types'
import { isWslMoveRepoHostOwned } from '../../../persistence/moving-wsl-projects/quiescence/wsl-move-scope-guard'
import type { ProjectExecutionRuntimeResolution } from '../../../../shared/execution-host/project-execution-runtime'
import type {
  RuntimeWorktreeScanOptions,
  RuntimeWorktreeScanResult
} from './repo-worktree-resolution-scan'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../../shared/execution-host/execution-host'
import { withUnregisteredRemovalCheckouts } from '../../../workspaces/removal/worktree-removal-listing'
import { withoutInFlightWorktreeCreates } from '../../../workspaces/creation/worktree-create-in-flight'
import { preserveFolderUpgradeWorktreePathAsync } from '../../../workspaces/catalog/folder-upgrade-worktree-path'
import { collapsePathEqualWorktreeRows } from '../../../workspaces/catalog/path-equal-worktree-rows'
import { readRuntimeWorktreeMetadata } from './runtime-listing-metadata'
import { peekWorktreeMetaForRepo } from '../../../persistence/host-qualified-worktree-meta'
import type { GitWorktreeInfo } from '../../../../shared/worktree/types'
import {
  peekWorktreeCatalog,
  retireObsoleteWorktreeCatalogs
} from '../../../workspaces/catalog/repo-worktree-catalog-owner'
import {
  claimRuntimeLineagePrune,
  rememberRuntimeWorktreeListing,
  runtimeResultForObservation,
  runtimeWorktreeListingFor
} from './runtime-worktree-catalog-read'
import * as ScanCache from './runtime-worktree-scan-cache'
import {
  collectAgentWorkerWorkspaces,
  collectAgentWorkspaceSet,
  type AgentWorkerWorkspace,
  type AgentWorkspaceSet
} from '../process-listing/agent-workspace-set'
const RESOLVED_WORKTREE_CACHE_TTL_MS = 1000

export abstract class RuntimeWorkspaceCatalog extends OrcaRuntimeWithReadKittyFile {
  private readonly worktreeRowMemo = new WorktreeRowProjectionMemo<RepoWorktreeRow>()

  protected abstract readRepoWorktreeCatalog(
    ...args: Parameters<RuntimeWorkspaceRepoScanRefresh['readRepoWorktreeCatalog']>
  ): ReturnType<RuntimeWorkspaceRepoScanRefresh['readRepoWorktreeCatalog']>

  protected abstract listStoredWorktreesForResolution(repo: Repo): GitWorktreeInfo[]

  protected listKnownResolvedWorktreesForExplicitTarget(
    targetWorktreeId: string,
    targetWorktree: ResolvedWorktree | null
  ): ResolvedWorktree[] {
    if (!this.store || !targetWorktree) {
      return []
    }
    const target = splitWorktreeIdForFilesystem(targetWorktreeId)
    if (!target?.repoId || !target.worktreePath) {
      // Folder workspace keys have no repo/path tuple, but the converted row
      // is already authoritative for this explicit target.
      return [targetWorktree]
    }
    const allMeta = this.store.getAllWorktreeMeta()
    const indexed = getIndexedCatalogWorktreeIds(allMeta, target)
    const worktreeIds = new Set(indexed)
    if (!indexed) {
      for (const worktreeId in allMeta) {
        if (!Object.hasOwn(allMeta, worktreeId)) {
          continue
        }
        const parsed = splitWorktreeIdForFilesystem(worktreeId)
        if (
          parsed?.repoId === target.repoId &&
          Boolean(parsed.worktreePath) &&
          (isPathInsideOrEqual(target.worktreePath, parsed.worktreePath) ||
            isPathInsideOrEqual(parsed.worktreePath, target.worktreePath))
        ) {
          worktreeIds.add(worktreeId)
        }
      }
    }
    worktreeIds.add(targetWorktreeId)

    const resolved: ResolvedWorktree[] = []
    const repos = createRepoRowExecutionHostLookup(this.store.getRepos())
    for (const worktreeId of worktreeIds) {
      const worktree =
        worktreeId === targetWorktreeId
          ? targetWorktree
          : this.buildResolvedWorktreeFromId(worktreeId, repos)
      if (worktree) {
        resolved.push(worktree)
      }
    }
    return resolved
  }

  /** A warm fleet snapshot already answers any selector for free, so scoped scanning must yield to it. */
  protected hasFreshResolvedWorktreeCache(): boolean {
    return this.resolvedWorktrees.isFresh(getWorktreeScanMutationRevision())
  }

  /** Each named agent's worker workspaces on this host, from one walk of the cached worktree snapshot. */
  async readAgentWorkerWorkspaces(
    botIds: readonly string[]
  ): Promise<Map<string, AgentWorkerWorkspace[]>> {
    const { worktrees } = await this.listResolvedWorktreeSnapshot()
    return collectAgentWorkerWorkspaces(this.store, worktrees, botIds)
  }

  /** A shared agent's workspaces on this host, from the cached worktree snapshot; null for no such bot. */
  async readAgentWorkspaceSet(botId: string): Promise<AgentWorkspaceSet | null> {
    const { worktrees } = await this.listResolvedWorktreeSnapshot()
    return collectAgentWorkspaceSet(this.store, worktrees, botId)
  }

  protected async listResolvedWorktrees(): Promise<ResolvedWorktree[]> {
    return (await this.listResolvedWorktreeSnapshot()).worktrees
  }

  protected async listResolvedWorktreeSnapshot(): Promise<ResolvedWorktreeSnapshot> {
    if (!this.store) {
      return { worktrees: [], platformByRepoId: new Map() }
    }
    return this.resolvedWorktrees.getSnapshot(
      () => this.computeResolvedWorktrees(),
      RESOLVED_WORKTREE_CACHE_TTL_MS,
      getWorktreeScanMutationRevision()
    )
  }

  protected async computeResolvedWorktrees(): Promise<ResolvedWorktreeSnapshot> {
    if (!this.store) {
      return { worktrees: [], platformByRepoId: new Map() }
    }
    const metaById = this.store.getAllWorktreeMeta() ?? {}
    const repos = this.store.getRepos()
    const repoOwners = createRepoRowExecutionHostLookup(repos)
    const projectRuntimeByRepoId = resolveLocalProjectRuntimesForRepos(this.requireStore(), repos)
    const platformByRepoId = platformsByRepoId(repos, projectRuntimeByRepoId)
    const deps = this.repoWorktreeRowDeps()
    const perRepoWorktrees = await Promise.all(
      repos.map(
        async (repo) =>
          await resolveRepoWorktreeRows(
            deps,
            repo,
            metaById,
            projectRuntimeByRepoId,
            repoOwners.rowsFor(repo.id).length
          )
      )
    )
    // Repos registered while scans awaited keep their rows.
    this.worktreeRowMemo.retainRepos(
      new Set(this.requireStore().getRepos().map(worktreeRowMemoRepoKey))
    )
    const lineageById = this.store?.getAllWorktreeLineage?.() ?? {}
    const worktrees = projectResolvedWorktreeLineage(perRepoWorktrees.flat(), lineageById)
    return { worktrees, platformByRepoId }
  }

  protected scanResolvedWorktreeRepos(): Promise<ResolvedWorktreeRepoScans> {
    return scanResolvedWorktreeRepos(
      this.store,
      this.repoWorktreeRowDeps.bind(this),
      (repo) => this.peekRepoWorktreeObservation(repo)?.observation
    )
  }

  protected pruneUnregisteredWorktreeScans(): void {
    retireObsoleteWorktreeCatalogs()
  }

  protected peekRepoWorktreeObservation(repo: Repo) {
    return this.store
      ? peekWorktreeCatalog(repo, ScanCache.resolveWorktreeScanRuntime(this.store, repo).runtimeKey)
      : null
  }

  protected getCachedSuccessfulScan(repo: Repo, purpose: 'listing' | 'notification') {
    const known = this.peekRepoWorktreeObservation(repo)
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
  protected peekRepoWorktreeListing(repo: Repo): RuntimeWorktreeScanResult | undefined {
    const known = this.peekRepoWorktreeObservation(repo)
    if (!known) {
      return undefined
    }
    const result = runtimeResultForObservation(known.observation)
    return runtimeWorktreeListingFor(result) ?? result
  }

  /** The fleet listing from cached scans and the store as it is now, synchronously. */
  protected joinResolvedWorktreeScans(scans: ResolvedWorktreeRepoScans): ResolvedWorktreeScanJoin {
    return joinResolvedWorktreeScans(
      this.store,
      () => ({
        ...this.repoWorktreeRowDeps(),
        listFolderWorkspaces: (repo, count) =>
          projectRuntimeFolderWorkspaces(this.requireStore(), repo, count)
      }),
      scans
    )
  }

  protected repoWorktreeRowDeps(): RepoWorktreeRowDeps {
    const store = this.requireStore()
    return {
      store,
      scanRepo: (repo, projectRuntimeByRepoId) =>
        this.listRepoWorktreesForListing(repo, projectRuntimeByRepoId),
      getCachedSuccessfulScan: (repo) => this.getCachedSuccessfulScan(repo, 'listing'),
      claimLineagePrune: claimRuntimeLineagePrune,
      listFolderWorkspaces: (repo, repoOwnerCount) =>
        listRuntimeFolderWorkspaces(store, repo, repoOwnerCount),
      rowMemo: this.worktreeRowMemo
    }
  }

  protected async resolveExplicitWorktreeIdScoped(
    worktreeId: string,
    requiredHostId?: ExecutionHostId,
    reads?: ScopedWorktreeReads
  ): Promise<ResolvedWorktree | null> {
    if (!this.store) {
      return null
    }
    // Narrowed projections can't prune the memo, so they don't fill it either.
    return await resolveScopedWorktreeIdRow(
      { ...this.repoWorktreeRowDeps(), rowMemo: undefined },
      worktreeId,
      requiredHostId,
      reads
    )
  }

  /** The resolution scan plus the checkouts this host's removals own that Git no longer lists. */
  protected async listRepoWorktreesForListing(
    repo: Repo,
    projectRuntimeByRepoId?: ReadonlyMap<string, ProjectExecutionRuntimeResolution>,
    options: RuntimeWorktreeScanOptions = {}
  ): Promise<RuntimeWorktreeScanResult> {
    const cached = await this.listRepoWorktreesForResolution(repo, projectRuntimeByRepoId, options)
    const store = this.requireStore()
    // Paired detectedList must retain folder-upgrade locators or folder ids lose metadata and terminals (#30150).
    const scan = {
      ...cached,
      worktrees: collapsePathEqualWorktreeRows(
        repo,
        await preserveFolderUpgradeWorktreePathAsync(repo, cached.worktrees),
        options.observationOnly
          ? (id) => !!peekWorktreeMetaForRepo(store, id, repo)
          : (id) => !!readRuntimeWorktreeMetadata(store, repo, id)
      )
    }
    const local = getRepoExecutionHostId(repo) === LOCAL_EXECUTION_HOST_ID
    // Last-good or stored rows from a failed scan can name a checkout still being created, too.
    const listing: RuntimeWorktreeScanResult = !local
      ? scan
      : scan.ok && !options.observationOnly
        ? {
            ok: true,
            worktrees: await withUnregisteredRemovalCheckouts(
              repo.id,
              withoutInFlightWorktreeCreates(repo.id, scan.worktrees)
            )
          }
        : { ...scan, worktrees: withoutInFlightWorktreeCreates(repo.id, scan.worktrees) }
    rememberRuntimeWorktreeListing(cached, listing, !options.observationOnly)
    return listing
  }

  protected async listRepoWorktreesForResolution(
    repo: Repo,
    projectRuntimeByRepoId?: ReadonlyMap<string, ProjectExecutionRuntimeResolution>,
    options: RuntimeWorktreeScanOptions = {}
  ): Promise<RuntimeWorktreeScanResult> {
    const { projectRuntime, runtimeKey, sshConnectionId } = ScanCache.resolveWorktreeScanRuntime(
      this.requireStore(),
      repo,
      projectRuntimeByRepoId
    )
    // Why: this process serves no SSH git, so an SSH repo answers from its stored rows. A moved
    // project's retained local row is its WSL host's now: still listed, never read with Git here.
    if (sshConnectionId || isWslMoveRepoHostOwned(repo)) {
      return { ok: false, worktrees: this.listStoredWorktreesForResolution(repo), storedRows: true }
    }
    return await this.readRepoWorktreeCatalog(repo, projectRuntime, runtimeKey, options)
  }

  listRepos(): Repo[] {
    return this.store?.getRepos() ?? []
  }
}
