import { getRepoExecutionHostId, type ExecutionHostId } from '#shared/execution-host/execution-host'
import type { FolderWorkspace } from '#shared/folder-workspaces/folder-workspace-types'
import type { Repo } from '#shared/repository/repo-types'
import type { WorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import type {
  CrossStoreWorkspaceLineage,
  WorkspaceLineage,
  WorktreeLineage
} from '#shared/worktree/lineage-types'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import { OrcaRuntimeWithAgentOrchestrationDependencies } from '../../orchestration/crew/runtime-agent-orchestration-dependencies'
import { BotWorktreeLineageController } from '../lineage/runtime-bot-worktree-lineage-controller'
import type { RuntimeWorktreeLineageController } from '../lineage/runtime-worktree-lineage-controller'
import type {
  WorktreeLineageInput,
  WorktreeLineageResolution
} from '../lineage/runtime-worktree-lineage-resolution'
import type {
  AgentWorkerWorkspace,
  AgentWorkspaceSet
} from '../process-listing/agent-workspace-set'
import { RuntimeWorkspaceSelection } from '../runtime-workspace-selection'
import { RuntimeWorkspaceFileTargets } from '../workspace-file-session-targets'
import { WorkspaceSelectorLookup } from '../workspace-selector-lookup'
import type { RuntimeRepoSelector } from './runtime-repo-selector'
import {
  RuntimeResolvedWorktreeCache,
  type ResolvedWorktreeSnapshot
} from './runtime-resolved-worktree-cache'
import type { ResolvedWorktree } from './runtime-worktree-path-identity'
import type { ScopedWorktreeReads } from './scoped-worktree-row-resolution'
import type { GitWorktreeSelectorOptions } from './workspace-selector-candidates'
import { ResolvedWorktreeCatalog } from './resolved-worktree-catalog'
import { RepoWorktreeScans } from './repo-worktree-scans'

/** The host's workspaces: their Git scans, the listing joined from them, selectors and lineage. */
export abstract class RuntimeWorkspaceCatalog extends OrcaRuntimeWithAgentOrchestrationDependencies {
  protected abstract folderWorkspaceToResolvedWorktree(folder: FolderWorkspace): ResolvedWorktree
  protected abstract floatingWorkspaceToResolvedWorktree(path: string): ResolvedWorktree
  protected abstract resolveFloatingWorkspacePath(): Promise<string>

  protected readonly resolvedWorktrees = new RuntimeResolvedWorktreeCache()

  readonly repoScans = new RepoWorktreeScans({
    getStore: () => this.store,
    requireStore: () => this.requireStore()
  })

  readonly worktreeCatalog = new ResolvedWorktreeCatalog(
    { getStore: () => this.store, requireStore: () => this.requireStore() },
    this.repoScans,
    this.resolvedWorktrees
  )

  protected readonly workspaceSelectors = new WorkspaceSelectorLookup(
    {
      getStore: () => this.store,
      validateExplicitWorktreeId: (selector) =>
        this.getValidatedExplicitWorktreeIdSelector(selector),
      listResolvedWorktrees: () => this.listResolvedWorktrees()
    },
    this.worktreeCatalog,
    this.repoScans,
    this.resolvedWorktrees
  )

  protected readonly workspaceSelection = new RuntimeWorkspaceSelection({
    getStore: () => this.store,
    resolveCandidate: (...args) => this.workspaceSelectors.resolveWorkspace(...args),
    folderToWorktree: (folder) => this.folderWorkspaceToResolvedWorktree(folder),
    floatingToWorktree: (path) => this.floatingWorkspaceToResolvedWorktree(path)
  })

  protected readonly runtimeFileTargets = new RuntimeWorkspaceFileTargets({
    getStore: () => this.store,
    requireStore: () => this.requireStore(),
    resolveFolderScope: (selector, options) =>
      this.workspaceSelection.folderLaunchScope(selector, options),
    folderToWorktree: (folder) => this.folderWorkspaceToResolvedWorktree(folder),
    resolveFloatingPath: () => this.resolveFloatingWorkspacePath(),
    floatingToWorktree: (path) => this.floatingWorkspaceToResolvedWorktree(path),
    resolveGitWorktree: (selector, scopedReads, options) =>
      this.resolveGitWorktreeSelector(selector, undefined, scopedReads, options),
    peekListedWorktrees: (worktreeId) => {
      const snapshot = this.worktreeCatalog.isFresh() ? this.resolvedWorktrees.peek() : null
      return snapshot
        ? (this.resolvedWorktrees.matchById(snapshot.worktrees, worktreeId) ?? undefined)
        : undefined
    }
  })

  protected readonly worktreeLineage = BotWorktreeLineageController.forRuntime(this, {
    getStore: () => this.store,
    getDb: () => this.getOrchestrationDbIfAvailable(),
    resolveWorkspace: (selector, options) =>
      this.workspaceSelectors.resolveWorkspace(selector, options),
    showTerminal: (handle) => this.showTerminal(handle)
  })

  protected resolveWorkspaceSelector(
    ...args: Parameters<RuntimeWorkspaceSelection['resolve']>
  ): Promise<ResolvedWorktree> {
    return this.workspaceSelection.resolve(...args)
  }

  protected resolveRuntimeGitTarget(
    worktreeSelector: string,
    options?: GitWorktreeSelectorOptions
  ): ReturnType<RuntimeWorkspaceFileTargets['resolveGitTarget']> {
    return this.runtimeFileTargets.resolveGitTarget(worktreeSelector, options)
  }

  resolveRuntimeFileTarget(
    worktreeSelector: string,
    options?: GitWorktreeSelectorOptions
  ): ReturnType<RuntimeWorkspaceFileTargets['resolveFileTarget']> {
    return this.runtimeFileTargets.resolveFileTarget(worktreeSelector, options)
  }

  resolveRuntimeWorkspacePath(workspaceId: string): Promise<string> {
    return this.runtimeFileTargets.resolveWorkspacePath(workspaceId)
  }

  createRuntimeWorkspacePathResolver(): (workspaceId: string) => Promise<string | null> {
    return this.runtimeFileTargets.createWorkspacePathResolver()
  }

  requireStore(): RuntimeStore {
    if (!this.store) {
      throw new Error('runtime_unavailable')
    }
    return this.store
  }

  listRepos(): Repo[] {
    return this.store?.getRepos() ?? []
  }

  protected async listResolvedWorktrees(): Promise<ResolvedWorktree[]> {
    return (await this.listResolvedWorktreeSnapshot()).worktrees
  }

  protected listResolvedWorktreeSnapshot(): Promise<ResolvedWorktreeSnapshot> {
    return this.worktreeCatalog.snapshot()
  }

  protected async getResolvedWorktreeMap(): Promise<Map<string, ResolvedWorktree>> {
    return new Map((await this.listResolvedWorktrees()).map((worktree) => [worktree.id, worktree]))
  }

  readAgentWorkerWorkspaces(
    botIds: readonly string[]
  ): Promise<Map<string, AgentWorkerWorkspace[]>> {
    return this.worktreeCatalog.readAgentWorkerWorkspaces(botIds)
  }

  readAgentWorkspaceSet(botId: string): Promise<AgentWorkspaceSet | null> {
    return this.worktreeCatalog.readAgentWorkspaceSet(botId)
  }

  invalidateResolvedWorktreeCache(): void {
    this.resolvedWorktrees.invalidateResolved()
  }

  invalidateWorktreeScanCacheForRepo(repoId: string): void {
    this.repoScans.invalidate(repoId)
  }

  invalidateWorktreeCatalog(repoId: string): void {
    this.invalidateResolvedWorktreeCache()
    this.invalidateWorktreeScanCacheForRepo(repoId)
  }

  protected resolveGitWorktreeSelector(
    selector: string,
    requiredHostId?: ExecutionHostId,
    reads?: ScopedWorktreeReads,
    options?: GitWorktreeSelectorOptions
  ): Promise<ResolvedWorktree> {
    return this.workspaceSelectors.resolveGitWorktree(selector, requiredHostId, reads, options)
  }

  protected resolveRepoSelector(selector: RuntimeRepoSelector): Promise<Repo> {
    return this.workspaceSelectors.resolveRepo(selector)
  }

  /** `childRepo` scopes the parent to the new worktree's execution host (#12757). */
  resolveLineageForWorktreeCreate(
    input?: WorktreeLineageInput,
    childRepo?: Repo
  ): Promise<WorktreeLineageResolution> {
    return this.worktreeLineage.resolveCreate(
      input,
      childRepo ? getRepoExecutionHostId(childRepo) : undefined
    )
  }

  listWorktreeLineage(): Promise<Record<string, WorktreeLineage>> {
    return this.worktreeLineage.listWorktreeLineage()
  }

  listWorkspaceLineage(): Promise<Record<WorkspaceKey, WorkspaceLineage>> {
    return this.worktreeLineage.listWorkspaceLineage()
  }

  listCrossStoreLineage(): Record<WorkspaceKey, CrossStoreWorkspaceLineage> {
    return this.store?.getAllCrossStoreWorkspaceLineage?.() ?? {}
  }

  resolveCallerParentForAnotherStore(
    ...args: Parameters<RuntimeWorktreeLineageController['resolveCallerParentForAnotherStore']>
  ): ReturnType<RuntimeWorktreeLineageController['resolveCallerParentForAnotherStore']> {
    return this.worktreeLineage.resolveCallerParentForAnotherStore(...args)
  }

  /** This store's installationId; cross-store records name their parent's store by it. */
  readStoreInstallationId(): Promise<string | undefined> {
    return this.worktreeLineage.readStoreInstallationId()
  }

  /** Durable bot ownership of an actor running in `workspaceId`, for paired-server creates. */
  resolveActorBotOwner(
    workspaceId: string,
    callerAgentSessionId?: string
  ): ReturnType<RuntimeWorktreeLineageController['resolveActorBotOwner']> {
    return this.worktreeLineage.resolveActorBotOwner(workspaceId, callerAgentSessionId)
  }
}
