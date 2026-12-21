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

  /** Batch-resolve workspace paths sharing one repo/folder lookup across all ids. */
  async resolveRuntimeWorkspacePaths(
    workspaceIds: readonly string[]
  ): Promise<Map<string, string | null>> {
    const unique = [...new Set(workspaceIds)]
    const results = new Map<string, string | null>()
    if (unique.length === 0) {
      return results
    }
    const store = this.store
    const scopedReads = createScopedWorktreeReads()
    const getRepoRegistrations = store?.getRepoRegistrations?.bind(store)
    const hostLookup = getRepoRegistrations
      ? createRepoExecutionHostLookup((repoId) => getRepoRegistrations(repoId))
      : undefined
    let folderScopeOptions: { folderCatalog: FolderCatalog } | undefined
    let floatingPathPromise: Promise<string> | undefined
    const batch: RuntimeFileTargetBatch = {
      scopedReads,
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
    await forEachWithConcurrency(unique, WORKSPACE_PATH_BATCH_CONCURRENCY, async (workspaceId) => {
      const resolved = await this.resolveRuntimeFileTargetWithBatch(
        `id:${workspaceId}`,
        batch
      ).catch(() => null)
      results.set(
        workspaceId,
        resolved ? (resolved.worktree.taskFolderRoot ?? resolved.worktree.path) : null
      )
    })
    return results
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
