import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { RepoWorktreeScans } from './repo-worktree-scans'
import type {
  RuntimeResolvedWorktreeCache,
  ResolvedWorktreeSnapshot
} from './runtime-resolved-worktree-cache'
import { WorktreeRowProjectionMemo } from './worktree-row-projection-memo'
import {
  type RepoWorktreeRow,
  resolveRepoWorktreeRows,
  worktreeRowMemoRepoKey,
  type RepoWorktreeRowDeps
} from './repo-worktree-row-resolution'
import { getWorktreeScanMutationRevision } from '../../../workspaces/catalog/local-worktree-scan-generation'
import {
  createRepoRowExecutionHostLookup,
  type RepoRowExecutionHostLookup
} from '#shared/execution-host/worktree-execution-host-resolution'
import { resolveLocalProjectRuntimesForRepos } from '../../../workspaces/execution-host/local-project-runtime-resolution'
import {
  platformsByRepoId,
  type ResolvedWorktreeRepoScans,
  scanResolvedWorktreeRepos,
  type ResolvedWorktreeScanJoin,
  joinResolvedWorktreeScans
} from './resolved-worktree-scan-join'
import { projectResolvedWorktreeLineage } from '#shared/worktree/lineage/resolved-worktree-lineage'
import type { ResolvedWorktree } from './runtime-worktree-path-identity'
import { splitWorktreeIdForFilesystem } from '#shared/worktree/id'
import { getIndexedCatalogWorktreeIds } from '../../../persistence/loading-store/worktree-metadata/worktree-meta-structure-index'
import { isPathInsideOrEqual } from '#shared/file-access/cross-platform-path'
import {
  type AgentWorkerWorkspace,
  collectAgentWorkerWorkspaces,
  type AgentWorkspaceSet,
  collectAgentWorkspaceSet
} from '../process-listing/agent-workspace-set'
import {
  projectRuntimeFolderWorkspaces,
  listRuntimeFolderWorkspaces
} from './runtime-worktree-filesystem'
import {
  claimRuntimeLineagePrune,
  rememberRuntimeWorktreeListing
} from './runtime-worktree-catalog-read'
import {
  type ExecutionHostId,
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '#shared/execution-host/execution-host'
import {
  type ScopedWorktreeReads,
  lineageConnectedRepos,
  resolveScopedWorktreeIdRow
} from './scoped-worktree-row-resolution'
import type { Repo } from '#shared/repository/repo-types'
import type { ProjectExecutionRuntimeResolution } from '#shared/execution-host/project-execution-runtime'
import type { RuntimeWorktreeScanResult } from './repo-worktree-resolution-scan'
import { collapsePathEqualWorktreeRows } from '../../../workspaces/catalog/path-equal-worktree-rows'
import { preserveFolderUpgradeWorktreePathAsync } from '../../../workspaces/catalog/folder-upgrade-worktree-path'
import { readRuntimeWorktreeMetadata } from './runtime-listing-metadata'
import { withUnregisteredRemovalCheckouts } from '../../../workspaces/removal/worktree-removal-listing'
import { withoutInFlightWorktreeCreates } from '../../../workspaces/creation/worktree-create-in-flight'
import { resolveWorktreeMetaOwner } from '../../../persistence/host-qualified-worktree-meta'
import { resolvedWorktreeRow, resolvedWorktreeForHost } from './resolved-worktree-row'

const RESOLVED_WORKTREE_CACHE_TTL_MS = 1000
type ResolvedWorktreeCatalogHost = {
  getStore(): RuntimeStore | null
  requireStore(): RuntimeStore
}
/** Every worktree and folder workspace this host lists, joined from repo scans and saved metadata. */
export class ResolvedWorktreeCatalog {
  constructor(
    private readonly host: ResolvedWorktreeCatalogHost,
    private readonly scans: RepoWorktreeScans,
    private readonly cache: RuntimeResolvedWorktreeCache
  ) {}

  private get store(): RuntimeStore | null {
    return this.host.getStore()
  }

  private readonly rowMemo = new WorktreeRowProjectionMemo<RepoWorktreeRow>()

  async snapshot(): Promise<ResolvedWorktreeSnapshot> {
    if (!this.store) {
      return { worktrees: [], platformByRepoId: new Map() }
    }
    return this.cache.getSnapshot(
      () => this.compute(),
      RESOLVED_WORKTREE_CACHE_TTL_MS,
      getWorktreeScanMutationRevision()
    )
  }

  /** Scans only `repo` and the repos its lineage reaches, never joining or replacing the fleet snapshot. */
  async listForRepo(repo: Repo): Promise<ResolvedWorktree[]> {
    if (!this.store || this.isFresh()) {
      return (await this.snapshot()).worktrees
    }
    const scoped = lineageConnectedRepos(this.store, repo)
    const { worktrees } = await this.compute(scoped)
    // A parent set during the scan can live in a repo it left out; list again with that repo.
    const scannedIds = new Set(scoped.map(({ id }) => id))
    const complete = lineageConnectedRepos(this.store, repo).every(({ id }) => scannedIds.has(id))
    return complete ? worktrees : this.listForRepo(repo)
  }

  async compute(
    scopedRepos?: readonly Repo[],
    readOnlyAdmission = false
  ): Promise<ResolvedWorktreeSnapshot> {
    if (!this.store) {
      return { worktrees: [], platformByRepoId: new Map() }
    }
    const metaById = this.store.getAllWorktreeMeta() ?? {}
    const repos = scopedRepos ?? this.store.getRepos()
    // Owner counts are fleet-wide even for a scoped scan, so rows keep the same ids.
    const repoOwners = createRepoRowExecutionHostLookup(this.store.getRepos())
    const projectRuntimeByRepoId = resolveLocalProjectRuntimesForRepos(
      this.host.requireStore(),
      repos
    )
    const platformByRepoId = platformsByRepoId(repos, projectRuntimeByRepoId)
    const deps = this.rowDeps(readOnlyAdmission)
    if (readOnlyAdmission) {
      deps.readOnlyAdmission = true
      deps.listFolderWorkspaces = (repo, count) =>
        projectRuntimeFolderWorkspaces(this.host.requireStore(), repo, count)
    }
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
    this.rowMemo.retainRepos(
      new Set(this.host.requireStore().getRepos().map(worktreeRowMemoRepoKey))
    )
    const lineageById = this.store.getAllWorktreeLineage()
    const worktrees = projectResolvedWorktreeLineage(perRepoWorktrees.flat(), lineageById)
    return { worktrees, platformByRepoId }
  }

  /** Counts every change to the listed workspaces; a snapshot whose scan it moved past may be stale. */
  revision(): number {
    return this.cache.generation + getWorktreeScanMutationRevision()
  }

  isCurrent(): boolean {
    return this.cache.isCurrent(getWorktreeScanMutationRevision())
  }

  /** A warm fleet snapshot already answers any selector for free, so scoped scanning must yield to it. */
  isFresh(): boolean {
    return this.cache.isFresh(getWorktreeScanMutationRevision())
  }

  knownForTarget(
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
        worktreeId === targetWorktreeId ? targetWorktree : this.fromId(worktreeId, repos)
      if (worktree) {
        resolved.push(worktree)
      }
    }
    return resolved
  }

  /** Each named agent's worker workspaces on this host, from one walk of the cached worktree snapshot. */
  async readAgentWorkerWorkspaces(
    botIds: readonly string[]
  ): Promise<Map<string, AgentWorkerWorkspace[]>> {
    const { worktrees } = await this.snapshot()
    return collectAgentWorkerWorkspaces(this.store, worktrees, botIds)
  }

  /** A shared agent's workspaces on this host, from the cached worktree snapshot; null for no such bot. */
  async readAgentWorkspaceSet(botId: string): Promise<AgentWorkspaceSet | null> {
    const { worktrees } = await this.snapshot()
    return collectAgentWorkspaceSet(this.store, worktrees, botId)
  }

  scanRepos(): Promise<ResolvedWorktreeRepoScans> {
    return scanResolvedWorktreeRepos(
      this.store,
      () => this.rowDeps(),
      (repo) => this.scans.peekObservation(repo)?.observation
    )
  }

  /** The fleet listing from cached scans and the store as it is now, synchronously. */
  joinScans(scans: ResolvedWorktreeRepoScans): ResolvedWorktreeScanJoin {
    return joinResolvedWorktreeScans(
      this.store,
      () => ({
        ...this.rowDeps(),
        listFolderWorkspaces: (repo, count) =>
          projectRuntimeFolderWorkspaces(this.host.requireStore(), repo, count)
      }),
      scans
    )
  }

  rowDeps(readOnlyAdmission = false): RepoWorktreeRowDeps {
    const store = this.host.requireStore()
    return {
      store,
      scanRepo: (repo, projectRuntimeByRepoId) =>
        this.listRepo(repo, projectRuntimeByRepoId, { readOnlyAdmission }),
      getCachedSuccessfulScan: (repo) => this.scans.cachedSuccess(repo, 'listing'),
      claimLineagePrune: claimRuntimeLineagePrune,
      listFolderWorkspaces: (repo, repoOwnerCount) =>
        listRuntimeFolderWorkspaces(store, repo, repoOwnerCount),
      rowMemo: this.rowMemo
    }
  }

  async resolveScopedId(
    worktreeId: string,
    requiredHostId?: ExecutionHostId,
    reads?: ScopedWorktreeReads
  ): Promise<ResolvedWorktree | null> {
    if (!this.store) {
      return null
    }
    // Narrowed projections can't prune the memo, so they don't fill it either.
    return await resolveScopedWorktreeIdRow(
      { ...this.rowDeps(), rowMemo: undefined },
      worktreeId,
      requiredHostId,
      reads
    )
  }

  /** The resolution scan plus the checkouts this host's removals own that Git no longer lists. */
  async listRepo(
    repo: Repo,
    projectRuntimeByRepoId?: ReadonlyMap<string, ProjectExecutionRuntimeResolution>,
    options: { claimsHygiene?: boolean; readOnlyAdmission?: boolean } = {}
  ): Promise<RuntimeWorktreeScanResult> {
    const cached = await this.scans.list(repo, projectRuntimeByRepoId, options)
    const store = this.host.requireStore()
    const readOnly = options.readOnlyAdmission
    // Paired detectedList must retain folder-upgrade locators or folder ids lose metadata and terminals (#30150).
    const scan = {
      ...cached,
      worktrees: collapsePathEqualWorktreeRows(
        repo,
        await preserveFolderUpgradeWorktreePathAsync(repo, cached.worktrees),
        (id) => readRuntimeWorktreeMetadata(store, repo, id, undefined, readOnly) !== undefined
      )
    }
    const local = getRepoExecutionHostId(repo) === LOCAL_EXECUTION_HOST_ID
    // Last-good or stored rows from a failed scan can name a checkout still being created, too.
    const listing: RuntimeWorktreeScanResult = !local
      ? scan
      : scan.ok
        ? {
            ok: true,
            worktrees: await withUnregisteredRemovalCheckouts(
              repo.id,
              withoutInFlightWorktreeCreates(repo.id, scan.worktrees)
            )
          }
        : { ...scan, worktrees: withoutInFlightWorktreeCreates(repo.id, scan.worktrees) }
    rememberRuntimeWorktreeListing(cached, listing)
    return listing
  }

  fromId(
    worktreeId: string,
    knownRepos?: RepoRowExecutionHostLookup<Repo>
  ): ResolvedWorktree | null {
    const parsed = splitWorktreeIdForFilesystem(worktreeId)
    if (!parsed?.repoId || !parsed.worktreePath) {
      return null
    }
    // After the parse: floating and folder ids have no repo, and their polls must not index every repo.
    const repos = knownRepos ?? createRepoRowExecutionHostLookup(this.store?.getRepos() ?? [])
    const owner = this.store && resolveWorktreeMetaOwner(this.store, worktreeId, repos)
    if (!owner) {
      return null
    }
    return resolvedWorktreeRow(
      worktreeId,
      owner.hostId,
      repos.byHost(parsed.repoId, owner.hostId),
      this.store?.getWorktreeMeta(worktreeId)
    )
  }

  /** One known place's row from its own host's records: the repo registered there (keyed) and
   *  that host's metadata. Null when no repo is registered on that host. */
  forHost(worktreeId: string, hostId: ExecutionHostId): ResolvedWorktree | null {
    return this.store ? resolvedWorktreeForHost(this.store, worktreeId, hostId) : null
  }

  /** The saved row of a workspace only this computer can own, read without Git; null while it is being created. */
  savedLocal(worktreeId: string): ResolvedWorktree | null {
    const owner = this.store && resolveWorktreeMetaOwner(this.store, worktreeId)
    const row =
      owner?.hostId === LOCAL_EXECUTION_HOST_ID
        ? this.forHost(worktreeId, LOCAL_EXECUTION_HOST_ID)
        : null
    return row && withoutInFlightWorktreeCreates(row.repoId, [row]).length > 0 ? row : null
  }
}
