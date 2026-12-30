import { confirmedRepoLineageProject } from '#shared/workspace-lineage-policy'
import {
  ALL_EXECUTION_HOSTS_SCOPE,
  getRepoExecutionHostId
} from '#shared/execution-host/execution-host'
import { REPO_SEARCH_REFS_DEFAULT_LIMIT } from '#shared/git/refs/repo-search-limits'
import type { Repo } from '#shared/repository/repo-types'
import type { WorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import type { RuntimeRepoSearchRefs } from '#shared/worktree/catalog/runtime-worktree-contracts'
import type { WorkspaceLineage, WorktreeLineage } from '#shared/worktree/lineage-types'
import type { Worktree } from '#shared/worktree/types'
import type { RepoSearchRefSelectorForm } from '../../git/refs/resolution/legacy-ref-selectors'
import { scheduleMissingRepoGitRemoteIdentityEnrichment } from '../../workspaces/catalog/lazy-repo-git-enrichment'
import { getRuntimeBrowserPageRegistry } from '../browser/client-pages/runtime-browser-page-registry'
import { ProjectTerminalStop } from '../terminal/stop/project-terminal-stop'
import { BotWorktreeLineageController } from '../workspaces/lineage/runtime-bot-worktree-lineage-controller'
import type { RuntimeWorktreeLineageController } from '../workspaces/lineage/runtime-worktree-lineage-controller'
import { recordCreatedWorktreeLineage } from '../workspaces/lineage/runtime-worktree-lineage-recording'
import type {
  WorktreeLineageInput,
  WorktreeLineageResolution
} from '../workspaces/lineage/runtime-worktree-lineage-resolution'
import { teardownFolderWorkspacePtys } from '../workspaces/removal/folder-workspace-pty-teardown'
import { countRepoTerminalsNotKnownExited } from '../workspaces/removal/project-removal-impact'
import { RuntimeProjectGroupController } from './runtime-project-group-controller'
import type { RuntimeProjects, RuntimeProjectsDeps } from './runtime-projects-contract'
import { RuntimeRepositoryCommands } from './runtime-repository-commands'

export class RuntimeProjectsPart implements RuntimeProjects {
  readonly worktreeLineage: BotWorktreeLineageController

  readonly projectGroups = new RuntimeProjectGroupController({
    finishFolderCreation: (...args) =>
      this.deps.workspaceCreation().finishGroupFolderCreation(...args),
    getStore: () => this.deps.host.store,
    resolveRepo: (...args) =>
      this.deps.catalog.managedWorktreeQueries.resolveRepoForConnection(...args),
    notifyReposChanged: () => this.deps.events.notifyReposChanged(),
    assertNoLiveChildWorker: (targetIds) =>
      this.deps.workspaceRemoval.nestedWorktreeRemoval.assertNoLiveChildWorker(targetIds),
    resolveFolderConnectionId: (workspace) =>
      this.deps.catalog.workspaceSelection.folderConnectionId(workspace),
    acquireFileWatcherRemoval: (...args) => this.deps.commands.acquireFileWatcherRemoval(...args),
    teardownFolderWorkspacePtys: (...target) =>
      teardownFolderWorkspacePtys(
        {
          runtime: this.deps.host.service,
          getLocalProvider: () => this.deps.host.getLocalProvider(),
          onPtyStopped: this.deps.host.inputs.onPtyStopped
        },
        ...target
      ),
    cleanupRemovedFolderWorkspaceState: (worktreeId) => this.forgetRemovedFolder(worktreeId),
    emitWorktreeLifecycle: (event) => this.deps.events.worktreeLifecycleEvents.emit(event),
    isBotGroupHome: async (id) =>
      (await import('../../bots/groups/bot-group-runtime')).isBotGroupHomeFolderWorkspace(
        this.deps.orchestration,
        id
      )
  })

  readonly repositories = new RuntimeRepositoryCommands({
    getStore: () => this.deps.host.store,
    resolveRepo: (selector) => this.deps.catalog.resolveRepoSelector(selector),
    findRegisteredRepo: (selector) =>
      this.deps.catalog.workspaceSelectors.findRegisteredRepo(selector),
    invalidateResolvedWorktrees: () => this.deps.catalog.invalidateResolvedWorktreeCache(),
    invalidateWorktreeScan: (repoId) =>
      this.deps.catalog.invalidateWorktreeScanCacheForRepo(repoId),
    notifyReposChanged: () => this.deps.events.notifyReposChanged(),
    countLiveTerminalsForRepo: (repo) =>
      countRepoTerminalsNotKnownExited(repo, this.deps.records.ptysById.values(), (ptyId) =>
        this.deps.ptyHost.isPtyKnownExited(ptyId)
      ),
    forgetTerminalTopology: (repoId) => this.deps.records.topologyRevisionByRepo.delete(repoId),
    stopProjectTerminals: (repo, options) => this.stopTerminalsForProject(repo, options),
    notifyWorktreesChanged: (repoId, options) =>
      this.deps.events.notifyWorktreesChanged(repoId, options)
  })

  private readonly projectTerminalStop: ProjectTerminalStop

  constructor(private readonly deps: RuntimeProjectsDeps) {
    this.worktreeLineage = BotWorktreeLineageController.forRuntime(deps.host.service, {
      getStore: () => deps.host.store,
      getDb: () => deps.orchestration.openedDb,
      resolveWorkspace: (selector, options) =>
        deps.catalog.workspaceSelectors.resolveWorkspace(selector, options),
      showTerminal: (handle) => deps.queries.showTerminal(handle)
    })
    this.projectTerminalStop = createProjectTerminalStop(deps)
  }

  resolveLineageForWorktreeCreate(
    input?: WorktreeLineageInput,
    childRepo?: Repo
  ): Promise<WorktreeLineageResolution> {
    return this.worktreeLineage.resolveCreate(
      input,
      childRepo ? getRepoExecutionHostId(childRepo) : undefined,
      childRepo && this.deps.host.store?.getSettings?.().workspaceLineagePolicy === 'same-project'
        ? confirmedRepoLineageProject(
            {
              projects: this.deps.host.store?.getProjects?.() ?? [],
              projectHostSetups: this.deps.host.store?.getProjectHostSetups?.() ?? []
            },
            childRepo.id,
            getRepoExecutionHostId(childRepo)
          )
        : undefined
    )
  }

  recordCreatedWorktreeLineage(
    worktree: Pick<Worktree, 'id' | 'instanceId'>,
    lineageResolution: WorktreeLineageResolution
  ): ReturnType<typeof recordCreatedWorktreeLineage> {
    return recordCreatedWorktreeLineage(this.deps.host.store, worktree, lineageResolution)
  }

  listWorktreeLineage(): Promise<Record<string, WorktreeLineage>> {
    return this.worktreeLineage.listWorktreeLineage()
  }

  listWorkspaceLineage(): Promise<Record<WorkspaceKey, WorkspaceLineage>> {
    return this.worktreeLineage.listWorkspaceLineage()
  }

  resolveCallerParentForAnotherStore(
    ...args: Parameters<RuntimeWorktreeLineageController['resolveCallerParentForAnotherStore']>
  ): ReturnType<RuntimeWorktreeLineageController['resolveCallerParentForAnotherStore']> {
    return this.worktreeLineage.resolveCallerParentForAnotherStore(...args)
  }

  enrichMissingRepoGitRemoteIdentities(recheckRepoId?: string): void {
    if (!this.deps.host.store) {
      return
    }
    scheduleMissingRepoGitRemoteIdentityEnrichment(this.deps.host.store, {
      onChanged: this.onRepoIdentitiesEnriched,
      recheckRepoId
    })
  }

  async searchRepoRefs(
    repoSelector: string,
    query: string,
    limit = REPO_SEARCH_REFS_DEFAULT_LIMIT,
    selectorForm: RepoSearchRefSelectorForm = 'canonical',
    namespace?: 'remote',
    signal?: AbortSignal
  ): Promise<RuntimeRepoSearchRefs> {
    return this.repositories.refQueries.search(
      repoSelector,
      query,
      limit,
      selectorForm,
      namespace,
      signal
    )
  }

  stopTerminalsForProject(
    ...args: Parameters<ProjectTerminalStop['stop']>
  ): ReturnType<ProjectTerminalStop['stop']> {
    return this.projectTerminalStop.stop(...args)
  }

  // One identity: enrichment calls each distinct callback, and a burst of config writes coalesces.
  private readonly onRepoIdentitiesEnriched = (): void => {
    this.deps.catalog.invalidateResolvedWorktreeCache()
    this.deps.events.notifyReposChanged()
  }

  private async forgetRemovedFolder(worktreeId: string): Promise<void> {
    const { store, inputs } = this.deps.host
    await (store && this.deps.workspaceRemoval.removeWorktreeMetadataAndHistory(store, worktreeId))
    inputs.dropAgentStatusForRemovedWorktree?.(worktreeId, ALL_EXECUTION_HOSTS_SCOPE)
  }
}

function createProjectTerminalStop({
  host,
  records,
  ptyHost,
  browser,
  stops
}: RuntimeProjectsDeps): ProjectTerminalStop {
  return new ProjectTerminalStop(
    {
      getStore: () => host.store,
      getPtys: () => records.ptysById,
      getLeaves: () => records.leaves,
      stopTerminalsForWorktree: (selector, options) =>
        stops.stopTerminalsForWorktree(selector, options),
      getBrowserPages: () => getRuntimeBrowserPageRegistry(host.key),
      listEdgeSessionWorktreeIds: () => [
        ...browser.edgeCommands.emulatorWorktreeIds(),
        ...(browser.agentBrowserBridge?.tabWorktreeIds?.() ?? []).map((id) => id ?? '')
      ],
      releaseRemovedWorktreeHostSessions: (id, entryPoint) =>
        browser.releaseRemovedWorktreeHostSessions(id, entryPoint),
      chatTabs: host.service
    },
    ptyHost.projectSpawnAdmission,
    ptyHost.terminalLeases,
    stops.terminalInventory
  )
}
