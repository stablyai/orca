import { isMobileFileCall } from '../rpc/callers/active-call'
import { mobileTaskFileRoot } from '../files/mobile-task-file-root'
import type { OrcaRuntimeWithResolveBrowserNetworkExecutionHostForWorktree } from '../terminal/launch/terminal-workspace-scope'
import type { OrcaRuntimeWithTransitionGraphReloadToTerminalState } from '../session-graph/session-graph-authority'
import type { ResolvedWorktree } from './catalog/runtime-worktree-path-identity'
import type { Repo } from '../../../shared/repository/repo-types'
import {
  getConnectionExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import {
  createRepoExecutionHostLookup,
  type ExecutionHostOwnerLookup
} from '../../../shared/execution-host/worktree-execution-host-resolution'
import { forEachWithConcurrency } from '../../../shared/concurrency/map-with-concurrency'
import { buildFolderHostGroupIndex } from '../../../shared/folder-workspaces/folder-host-group-index'
import { folderIdOfSelector } from '../../../shared/workspace/identity/workspace-scope'
import { splitWorktreeIdForFilesystem } from '../../../shared/worktree/id'
import { getLocalProjectWorktreeGitOptions } from '../../workspaces/execution-host/project-runtime-git-options'
import {
  resolveWorktreeHostRouting,
  type LaunchHostRepo
} from './catalog/worktree-launch-host-repo'
import {
  createScopedWorktreeReads,
  peekScopedRepoOwners,
  readScopedRepoOwners,
  type ScopedWorktreeReads
} from './catalog/scoped-worktree-row-resolution'
import {
  createStoreWorkspaceDirectoryReader,
  type StoreWorkspaceDirectoryReader
} from './catalog/store-workspace-directory-resolution'
import { folderCatalogOf, type FolderCatalog } from './catalog/workspace-selector-candidates'
import { isFloatingWorkspaceSelector } from '../../../shared/workspace/identity/floating-workspace-worktree'
import { RuntimeMarkdownTabOperations } from '../files/paths/runtime-markdown-tab-operations'

const WORKSPACE_PATH_BATCH_CONCURRENCY = 16

type RuntimeFileTargetBatch = {
  readonly scopedReads: ScopedWorktreeReads
  getHostLookup: () => ExecutionHostOwnerLookup<LaunchHostRepo>
  getFolderScopeOptions: () => { folderCatalog: FolderCatalog }
  getFloatingWorkspacePath: () => Promise<string>
}

type RuntimeWorkspacePathBatch = RuntimeFileTargetBatch & {
  readonly storeDirectoryReader: StoreWorkspaceDirectoryReader
}
export abstract class RuntimeWorkspaceFileTargets extends RuntimeMarkdownTabOperations {
  protected abstract floatingWorkspaceToResolvedWorktree(
    ...args: Parameters<
      OrcaRuntimeWithResolveBrowserNetworkExecutionHostForWorktree['floatingWorkspaceToResolvedWorktree']
    >
  ): ReturnType<
    OrcaRuntimeWithResolveBrowserNetworkExecutionHostForWorktree['floatingWorkspaceToResolvedWorktree']
  >

  protected abstract resolveFloatingWorkspacePath(
    ...args: Parameters<
      OrcaRuntimeWithResolveBrowserNetworkExecutionHostForWorktree['resolveFloatingWorkspacePath']
    >
  ): ReturnType<
    OrcaRuntimeWithResolveBrowserNetworkExecutionHostForWorktree['resolveFloatingWorkspacePath']
  >

  protected abstract resolveFolderWorkspaceLaunchScope(
    ...args: Parameters<
      OrcaRuntimeWithTransitionGraphReloadToTerminalState['resolveFolderWorkspaceLaunchScope']
    >
  ): ReturnType<
    OrcaRuntimeWithTransitionGraphReloadToTerminalState['resolveFolderWorkspaceLaunchScope']
  >

  // Route by worktree host before repo id: same-id host twins and runtime-nested targets cannot use this client's arbitrary repo row (#11163).
  protected async resolveRuntimeGitTarget(worktreeSelector: string): Promise<{
    worktree: ResolvedWorktree
    repo?: Repo
    executionHostId: ExecutionHostId
    localGitOptions?: { wslDistro?: string }
  }> {
    const store = this.requireStore()
    // A folder workspace is its own folder, as its files are (a shared agent's Home is one).
    const folderScope = await this.resolveFolderWorkspaceLaunchScope(worktreeSelector)
    if (folderScope?.folderWorkspace) {
      return {
        worktree: this.folderWorkspaceToResolvedWorktree(folderScope.folderWorkspace),
        executionHostId: getConnectionExecutionHostId(folderScope.connectionId)
      }
    }
    const worktree = await this.resolveGitWorktreeSelector(worktreeSelector)
    const routing = resolveWorktreeHostRouting(store.getRepos(), worktree)
    if (routing.kind === 'ambiguous') {
      throw new Error('worktree_execution_host_unresolved')
    }
    const executionHostId = routing.kind === 'resolved' ? routing.hostId : LOCAL_EXECUTION_HOST_ID
    // Metadata only (shared-link paths, source-control AI defaults); routing is `executionHostId`.
    const repo =
      (routing.kind === 'resolved' ? routing.repo : null) ?? store.getRepo(worktree.repoId)
    const localGitOptions =
      repo && executionHostId === LOCAL_EXECUTION_HOST_ID
        ? getLocalProjectWorktreeGitOptions(store, repo)
        : {}
    return { worktree, repo, executionHostId, localGitOptions }
  }

  // Resolve the worktree's filesystem host; getRepo(id) conflates host twins, runtime targets, unresolved owners and local paths (#11163).
  async resolveRuntimeFileTarget(worktreeSelector: string): Promise<{
    checkoutPath?: string
    worktree: ResolvedWorktree
    executionHostId: ExecutionHostId
  }> {
    return this.resolveRuntimeFileTargetWithBatch(worktreeSelector)
  }

  /** Resolve a single workspace's directory (TaskFolder root for multi-repo workspaces). */
  async resolveRuntimeWorkspacePath(workspaceId: string): Promise<string> {
    const resolved = await this.resolveRuntimeFileTargetWithBatch(`id:${workspaceId}`)
    return resolved.worktree.taskFolderRoot ?? resolved.worktree.path
  }

  /** Create an incremental workspace directory resolver sharing one repo/folder/metadata lookup across calls without triggering cold Git worktree scans. */
  createRuntimeWorkspacePathResolver(): (workspaceId: string) => Promise<string | null> {
    const store = this.store
    const scopedReads = createScopedWorktreeReads()
    const getRepoRegistrations = store?.getRepoRegistrations?.bind(store)
    const hostLookup = getRepoRegistrations
      ? createRepoExecutionHostLookup((repoId) => getRepoRegistrations(repoId))
      : undefined
    let folderScopeOptions: { folderCatalog: FolderCatalog } | undefined
    let floatingPathPromise: Promise<string> | undefined
    const batch: RuntimeWorkspacePathBatch = {
      scopedReads,
      storeDirectoryReader: createStoreWorkspaceDirectoryReader(
        () => this.requireStore(),
        store,
        scopedReads
      ),
      // Prefer the batch's scoped repo snapshot if already built so row resolution and host routing never skew.
      getHostLookup: () =>
        peekScopedRepoOwners(scopedReads) ??
        hostLookup ??
        readScopedRepoOwners(this.requireStore(), scopedReads),
      getFolderScopeOptions: () => {
        if (!folderScopeOptions) {
          const catalog = folderCatalogOf(this.store)
          const foldersById = new Map<string, (typeof catalog.folderWorkspaces)[number][]>()
          for (const folder of catalog.folderWorkspaces) {
            const rows = foldersById.get(folder.id)
            if (rows) {
              rows.push(folder)
            } else {
              foldersById.set(folder.id, [folder])
            }
          }
          folderScopeOptions = {
            folderCatalog: {
              ...catalog,
              foldersById,
              groupIndex: buildFolderHostGroupIndex(catalog.projectGroups ?? [])
            }
          }
        }
        return folderScopeOptions
      },
      getFloatingWorkspacePath: () => (floatingPathPromise ??= this.resolveFloatingWorkspacePath())
    }
    const cache = new Map<string, Promise<string | null>>()
    return (workspaceId: string) => {
      let pending = cache.get(workspaceId)
      if (!pending) {
        pending = this.resolveRuntimeWorkspaceDirectoryWithBatch(workspaceId, batch)
        cache.set(workspaceId, pending)
      }
      return pending
    }
  }

  /** Batch-resolve workspace paths sharing one repo/folder/metadata lookup across all ids. */
  async resolveRuntimeWorkspacePaths(
    workspaceIds: readonly string[]
  ): Promise<Map<string, string | null>> {
    const unique = [...new Set(workspaceIds)]
    const results = new Map<string, string | null>()
    if (unique.length === 0) {
      return results
    }
    const resolveOne = this.createRuntimeWorkspacePathResolver()
    await forEachWithConcurrency(unique, WORKSPACE_PATH_BATCH_CONCURRENCY, async (workspaceId) => {
      results.set(workspaceId, await resolveOne(workspaceId).catch(() => null))
    })
    return results
  }

  private async resolveRuntimeWorkspaceDirectoryWithBatch(
    workspaceId: string,
    batch: RuntimeWorkspacePathBatch
  ): Promise<string | null> {
    const worktreeSelector = `id:${workspaceId}`
    if (isFloatingWorkspaceSelector(worktreeSelector)) {
      return await batch.getFloatingWorkspacePath().catch(() => null)
    }
    if (folderIdOfSelector(worktreeSelector) !== undefined) {
      const folderScope = await this.resolveFolderWorkspaceLaunchScope(
        worktreeSelector,
        batch.getFolderScopeOptions()
      ).catch(() => null)
      return folderScope?.folderWorkspace?.folderPath ?? null
    }
    const parsed = splitWorktreeIdForFilesystem(workspaceId)
    if (!parsed?.repoId || !parsed.worktreePath) {
      return null
    }
    // Read any fresh in-memory fleet snapshot synchronously so a TTL tick cannot trigger cold Git scans.
    const cachedSnapshot = this.hasFreshResolvedWorktreeCache()
      ? this.resolvedWorktrees.peek()
      : null
    if (cachedSnapshot) {
      const indexed = this.resolvedWorktrees.matchById(cachedSnapshot.worktrees, workspaceId)
      if (indexed && indexed.length === 1) {
        const target = this.runtimeFileTargetForWorktree(indexed[0]!, batch.getHostLookup())
        return target.worktree.taskFolderRoot?.trim() || target.worktree.path
      }
      if (indexed && indexed.length > 1) {
        throw new Error('worktree_execution_host_unresolved')
      }
    }
    return batch.storeDirectoryReader.resolveParsedWorktree(workspaceId, parsed)
  }

  private async resolveRuntimeFileTargetWithBatch(
    worktreeSelector: string,
    batch?: RuntimeFileTargetBatch
  ): Promise<{
    checkoutPath?: string
    worktree: ResolvedWorktree
    executionHostId: ExecutionHostId
  }> {
    // Floating workspaces have no row; resolve their authority centrally.
    if (isFloatingWorkspaceSelector(worktreeSelector)) {
      return {
        worktree: this.floatingWorkspaceToResolvedWorktree(
          await (batch ? batch.getFloatingWorkspacePath() : this.resolveFloatingWorkspacePath())
        ),
        executionHostId: LOCAL_EXECUTION_HOST_ID
      }
    }
    const folderScope =
      folderIdOfSelector(worktreeSelector) !== undefined
        ? await this.resolveFolderWorkspaceLaunchScope(
            worktreeSelector,
            batch?.getFolderScopeOptions()
          )
        : null
    if (folderScope?.folderWorkspace) {
      // Folder inference already rejects ambiguity; no repo row or runtime-environment owner can override it.
      return {
        worktree: this.folderWorkspaceToResolvedWorktree(folderScope.folderWorkspace),
        executionHostId: getConnectionExecutionHostId(folderScope.connectionId)
      }
    }

    const target = this.runtimeFileTargetForWorktree(
      await this.resolveGitWorktreeSelector(worktreeSelector, undefined, batch?.scopedReads),
      batch?.getHostLookup()
    )
    const { worktree } = target
    // Phone tabs and the file explorer share paths relative to the task, including sibling checkouts.
    const root = isMobileFileCall()
      ? mobileTaskFileRoot(worktree, target.executionHostId)
      : undefined
    if (root) {
      return { ...target, checkoutPath: worktree.path, worktree: { ...worktree, path: root } }
    }
    return target
  }

  protected runtimeFileTargetForWorktree(
    worktree: ResolvedWorktree,
    repoLookup?: ExecutionHostOwnerLookup<LaunchHostRepo>
  ): {
    worktree: ResolvedWorktree
    executionHostId: ExecutionHostId
  } {
    const store = this.requireStore()
    const getRepoRegistrations = store.getRepoRegistrations?.bind(store)
    const lookup: ExecutionHostOwnerLookup<LaunchHostRepo> | undefined =
      repoLookup ??
      (getRepoRegistrations
        ? createRepoExecutionHostLookup((repoId) => getRepoRegistrations(repoId))
        : undefined)
    const routing = lookup
      ? resolveWorktreeHostRouting([], worktree, lookup)
      : resolveWorktreeHostRouting(store.getRepos(), worktree)
    if (routing.kind === 'ambiguous') {
      throw new Error('worktree_execution_host_unresolved')
    }
    return {
      worktree,
      executionHostId: routing.kind === 'resolved' ? routing.hostId : LOCAL_EXECUTION_HOST_ID
    }
  }
}
