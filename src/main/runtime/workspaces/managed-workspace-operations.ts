import {
  parseWorkspaceKey,
  worktreeWorkspaceKey
} from '../../../shared/workspace/identity/workspace-scope'
import type { FolderWorkspace } from '../../../shared/folder-workspaces/folder-workspace-types'
import type { OrcaRuntimeWithResolveBrowserNetworkExecutionHostForWorktree } from '../terminal/launch/terminal-workspace-scope'
import type { RuntimeWorktreeListResult } from '../../../shared/worktree/catalog/runtime-worktree-contracts'
import type { DetectedWorktreeListResult, Worktree } from '../../../shared/worktree/types'
import type { Repo } from '../../../shared/repository/repo-types'
import type { RepoRowExecutionHostLookup } from '../../../shared/execution-host/worktree-execution-host-resolution'
import { assertWslMoveRepoWritable } from '../../persistence/moving-wsl-projects/quiescence/wsl-move-scope-guard'
import { stopMissingWorktreeTerminals } from './removal/missing-worktree-terminal-reconciliation'
import { isLocalWorktreeProvenRemoved } from './removal/removed-local-worktree-proof'
import type { WorktreeVisibilitySourceMatcher } from '../../../shared/worktree/visibility/visibility-sources'
import { isExplicitlyImportedExternalWorktreePath } from '../../../shared/worktree/visibility/external-worktree-inbox'
import type { RuntimeStore } from '../construction/runtime-store-contract'
import { getWorkspaceAttachments } from '../../../shared/workspace-attachments/workspace-attachments'
import type { TerminalWorkspaceLaunchScope } from '../orchestration/terminal-authority/structured-sessions/runtime-legacy-worker-terminal-recovery-types'
import type { ExecutionHostId } from '../../../shared/execution-host/execution-host'
import type { ScopedWorktreeReads } from './catalog/scoped-worktree-row-resolution'
import type { DetectedWorktreeQueryOptions } from './catalog/runtime-managed-worktree-query-dependencies'
import { launchTargetGitSelector } from './catalog/launch-target-git-selector'
import { RuntimeProjectLaunchContext } from './startup/runtime-project-launch-context'
import type { TuiAgent } from '../../../shared/agent-launch/catalog/tui-agent'
import {
  RuntimeWorkspaceFileTargetLookup,
  type FileTargetRequest
} from './known-workspace-file-target'
import { RuntimeWorkspacePortCommands } from './ports/runtime-workspace-port-commands'
import { RuntimeWorkspaceSleepOperations } from './sleep/runtime-workspace-sleep-operations'
import { resolveKeyedFolderWorkspaceSelection } from './catalog/workspace-selector-candidates'
const DEFAULT_WORKTREE_LIST_LIMIT = 200
export abstract class OrcaRuntimeWithListManagedWorktrees extends RuntimeWorkspaceSleepOperations {
  readonly workspacePorts = new RuntimeWorkspacePortCommands({
    requireStore: () => this.requireStore(),
    listResolvedWorktrees: () => this.listResolvedWorktrees(),
    resolveRuntimeFileTarget: (selector) => this.resolveRuntimeFileTarget(selector)
  })

  private readonly workspaceFileTargets = new RuntimeWorkspaceFileTargetLookup({
    getStore: () => this.store,
    listResolvedWorktrees: () => this.listResolvedWorktrees(),
    peekResolvedWorktrees: () => this.resolvedWorktrees.peek()?.worktrees,
    buildVisibilityMatchers: (...args) =>
      this.buildRuntimeVisibilitySourceMatchersByRepoId(...args),
    isWorktreeVisible: (...args) => this.isRuntimeWorktreeVisible(...args),
    resolveFolderWorkspaceConnectionId: (workspace) =>
      this.resolveFolderWorkspaceConnectionId(workspace),
    folderWorkspaceToResolvedWorktree: (workspace) =>
      this.folderWorkspaceToResolvedWorktree(workspace)
  })

  private readonly projectLaunch = new RuntimeProjectLaunchContext({
    resolveRepoSelector: (selector) => this.resolveRepoSelector(selector),
    requireStore: () => this.requireStore()
  })

  protected abstract resolveFolderWorkspaceSelector(
    selector: string,
    requiredHostId?: ExecutionHostId
  ): FolderWorkspace | null

  protected abstract resolveTerminalWorkspaceLaunchTarget(
    ...args: Parameters<
      OrcaRuntimeWithResolveBrowserNetworkExecutionHostForWorktree['resolveTerminalWorkspaceLaunchTarget']
    >
  ): ReturnType<
    OrcaRuntimeWithResolveBrowserNetworkExecutionHostForWorktree['resolveTerminalWorkspaceLaunchTarget']
  >

  protected resolveKnownWorkspaceFileTarget(
    absolutePath: string,
    executionHostId: ExecutionHostId
  ) {
    return this.workspaceFileTargets.resolveKnown(absolutePath, executionHostId)
  }

  peekPublishedWorkspaceFileTarget(request: FileTargetRequest) {
    return this.workspaceFileTargets.peekPublished(request)
  }

  detectProjectLaunchContext(repoSelector: string, onlyTuiAgent?: TuiAgent) {
    return this.projectLaunch.detect(repoSelector, onlyTuiAgent)
  }

  listManagedWorktrees(
    repoSelector?: string,
    limit = DEFAULT_WORKTREE_LIST_LIMIT,
    sourceDefaultsSupported = true
  ): Promise<RuntimeWorktreeListResult> {
    return this.managedWorktreeQueries.list(repoSelector, limit, sourceDefaultsSupported)
  }

  listRetiredWorktreeNames(repoSelector: string) {
    return this.managedWorktreeQueries.listRetiredNames(repoSelector)
  }

  async listDetectedManagedWorktrees(
    repoSelector: string,
    connectionId?: string | null,
    sourceDefaultsSupported = true,
    acceptRepoCatalogKind = true
  ): Promise<DetectedWorktreeListResult> {
    return this.listDetectedWorktreesForResolvedRepo(
      await this.resolveRepoSelectorForConnection(repoSelector, connectionId),
      { defaultsSupported: sourceDefaultsSupported, acceptRepoCatalogKind }
    )
  }

  listDetectedWorktreesForResolvedRepo(
    repo: Repo,
    options?: DetectedWorktreeQueryOptions
  ): Promise<DetectedWorktreeListResult> {
    return this.managedWorktreeQueries.listDetected(repo, options)
  }

  /** Merge a single import delta into the saved list so unrelated imports survive. */
  setExternalWorktreeImported(repo: Repo, path: string, imported: boolean): Repo {
    const store = this.requireStore()
    assertWslMoveRepoWritable(store, repo)
    const wasImported = isExplicitlyImportedExternalWorktreePath(path, repo)
    const updated = store.updateRepo(repo, {
      importedExternalWorktreePathsBase: imported ? [] : [path],
      importedExternalWorktreePaths: imported ? [path] : [],
      preserveForgottenWorktreePaths: true
    })
    if (!updated) {
      throw new Error('repo_not_found')
    }
    if (wasImported === imported) {
      return updated
    }
    this.invalidateResolvedWorktreeCache()
    this.notifyReposChanged()
    this.notifyWorktreesChanged(repo.id, { invalidateGitScans: false })
    return updated
  }

  async teardownMissingManagedWorktreeTerminals(
    repoSelector: string,
    knownWorktreeIds: readonly string[],
    connectionId?: string | null
  ): Promise<{ stoppedWorktreeIds: string[] }> {
    const repo = await this.resolveRepoSelectorForConnection(repoSelector, connectionId)
    // Stop PTYs against fresh host evidence: cached scans can miss removed Git registrations and strand processes after renderer purge.
    this.invalidateWorktreeScanCacheForRepo(repo.id)
    // Reuse the resolved repo; duplicate ids across hosts could make a second id lookup ambiguous and lose the sweep.
    const detected = await this.listDetectedWorktreesForResolvedRepo(repo)
    if (!detected.authoritative) {
      return { stoppedWorktreeIds: [] }
    }
    const detectedIds = detected.worktrees.map((worktree) => worktree.id)
    return await stopMissingWorktreeTerminals(repo, knownWorktreeIds, detectedIds, {
      runtime: this,
      getLocalProvider: () => this.getLocalProvider(),
      onPtyStopped: this.onPtyStopped ?? undefined,
      stopPty: async (ptyId, stop) => {
        const incarnation = this.ptysById.get(ptyId)?.incarnationId ?? null
        const settle = this.intentionalPtyStops.mark(ptyId, 'missing-worktree', incarnation)
        let stopped = false
        try {
          stopped = await stop()
          return { stopped, owner: stopped }
        } finally {
          settle(stopped)
        }
      }
    })
  }

  async isLocalWorktreeProvenRemoved(worktreeId: string): Promise<boolean> {
    return this.store !== null && isLocalWorktreeProvenRemoved(this.store, worktreeId)
  }

  protected resolveRepoSelectorForConnection(
    repoSelector: string,
    connectionId?: string | null
  ): Promise<Repo> {
    return this.managedWorktreeQueries.resolveRepoForConnection(repoSelector, connectionId)
  }

  protected isRuntimeWorktreeVisible(
    worktree: Worktree,
    worktreeVisibilitySourceMatcher?: WorktreeVisibilitySourceMatcher,
    sourceDefaultsSupported = true,
    providedSettings?: ReturnType<RuntimeStore['getSettings']>,
    repoLookup?: RepoRowExecutionHostLookup<Repo>
  ): boolean {
    return this.managedWorktreeQueries.isVisible(
      worktree,
      worktreeVisibilitySourceMatcher,
      sourceDefaultsSupported,
      providedSettings,
      repoLookup
    )
  }

  protected buildRuntimeVisibilitySourceMatchersByRepoId(
    worktrees: readonly Worktree[],
    sourceDefaultsSupported = true,
    providedSettings?: ReturnType<RuntimeStore['getSettings']>
  ): Map<string, WorktreeVisibilitySourceMatcher> {
    return this.managedWorktreeQueries.buildVisibilityMatchers(
      worktrees,
      sourceDefaultsSupported,
      providedSettings
    )
  }

  async showManagedWorktree(
    worktreeSelector: string,
    requiredHostId?: ExecutionHostId,
    options: { matchFolders?: boolean } = {}
  ) {
    const worktree = await this.resolveWorkspaceSelector(worktreeSelector, {
      requiredHostId,
      matchFolders: options.matchFolders
    })
    const childKey = worktreeWorkspaceKey(worktree.id)
    const crossStoreLineage = this.store?.getCrossStoreWorkspaceLineage?.(childKey)
    const workspaceLineage = this.store?.getWorkspaceLineage?.(childKey)
    return {
      ...worktree,
      linkedItems: getWorkspaceAttachments(worktree),
      // This row's same-store parent record (a folder parent has no worktree lineage); a same-path
      // twin's record reads as none.
      workspaceLineage:
        workspaceLineage &&
        (!workspaceLineage.childInstanceId ||
          workspaceLineage.childInstanceId === worktree.instanceId)
          ? workspaceLineage
          : null,
      // A parent on another machine; the same-store lineage fields stay null for it.
      ...(crossStoreLineage && crossStoreLineage.childInstanceId === worktree.instanceId
        ? { crossStoreLineage }
        : {})
    }
  }

  resolveManagedFolderWorkspace(selector: string, requiredHostId?: ExecutionHostId) {
    const store = this.requireStore()
    const projectGroups = store.getProjectGroups()
    const repos = store.getRepos()
    const selected = resolveKeyedFolderWorkspaceSelection(
      { folderWorkspaces: store.getFolderWorkspaces?.() ?? [], projectGroups, repos },
      selector,
      requiredHostId
    )
    return selected ? { ...selected, catalog: { projectGroups, repos } } : null
  }

  /**
   * The git worktree record behind a terminal workspace. Refuses the floating sentinel, which has
   * no such record — callers that only need to address the workspace want the scope below instead.
   */
  /** `reads`: one batch's owner-repo reads, so its lookups read each repo once. */
  async showManagedTerminalWorkspace(
    worktreeSelector: string,
    requiredHostId?: ExecutionHostId,
    reads?: ScopedWorktreeReads
  ) {
    const target = await this.resolveManagedTerminalWorkspaceTarget(
      worktreeSelector,
      requiredHostId,
      true,
      reads
    )
    if (!target.managedWorktree) {
      throw new Error('selector_not_found')
    }
    return target.managedWorktree
  }

  async resolveManagedTerminalWorkspaceTarget(
    worktreeSelector: string,
    requiredHostId?: ExecutionHostId,
    checkPath = true,
    reads?: ScopedWorktreeReads
  ) {
    const key = worktreeSelector.startsWith('id:') ? worktreeSelector.slice(3) : worktreeSelector
    const scope = parseWorkspaceKey(key)
    const folder =
      scope?.type === 'folder'
        ? this.resolveFolderWorkspaceSelector(worktreeSelector, requiredHostId)
        : undefined
    const gitSelector = reads ? launchTargetGitSelector(worktreeSelector) : null
    const resolved =
      requiredHostId && scope?.type !== 'folder'
        ? await this.showManagedWorktree(worktreeSelector, requiredHostId)
        : reads && gitSelector !== null
          ? // The Git row the launch target would resolve, through the batch's reads; a miss throws as there.
            await this.resolveGitWorktreeSelector(gitSelector, undefined, reads)
          : undefined
    return this.resolveTerminalWorkspaceLaunchTarget(
      worktreeSelector,
      undefined,
      {},
      resolved,
      folder ?? undefined,
      checkPath
    )
  }

  /**
   * Where a terminal workspace is, for every kind one can be: a git worktree, a folder workspace,
   * or the floating sentinel. This is the general answer — `id` and `path` are resolved the same
   * way for all three — so a caller that reads only those must ask for this rather than demand a
   * worktree record it never reads and lose the floating workspace to a `selector_not_found`.
   */
  async showTerminalWorkspaceLaunchScope(
    worktreeSelector: string
  ): Promise<TerminalWorkspaceLaunchScope> {
    return await this.resolveTerminalWorkspaceLaunchScope(worktreeSelector)
  }
}
