import { getRepoSshConnectionId, type ExecutionHostId } from '#shared/execution-host/execution-host'
import type { FolderWorkspace } from '#shared/folder-workspaces/folder-workspace-types'
import { folderWorkspaceToWorktree } from '#shared/folder-workspaces/folder-workspace-worktree'
import type { Repo } from '#shared/repository/repo-types'
import { executionHostOfPartition } from '#shared/workspace-session/teammate-homes-session-partition'
import { floatingWorkspaceToWorktree } from '#shared/workspace/identity/floating-workspace-worktree'
import type { DetectedWorktreeListResult } from '#shared/worktree/types'
import type { OrcaRuntimeService } from '../../orca-runtime'
import type { RuntimeApi } from '../../parts/part-api'
import { isWorkspaceNotificationMuted } from '../../push/notifications/workspace-notification-mute'
import { TerminalWorkspaceTargets } from '../../terminal/launch/terminal-workspace-targets'
import { workspaceIdentityFor } from '../../window-ownership/workspace-identity-resolution'
import { createLazyWorkspaceReferenceQueries } from '../references/lazy-workspace-reference-queries'
import { RuntimeWorkspaceSelection } from '../runtime-workspace-selection'
import { HostedReviewCheckouts } from '../source-control/hosted-review-checkouts'
import { WorkspaceAgentEnvironment } from '../startup/workspace-agent-environment'
import { WorkspaceSelectorLookup } from '../workspace-selector-lookup'
import { ExplicitWorktreeIds } from './explicit-worktree-ids'
import { managedFolderWorkspace } from './managed-folder-workspace'
import { managedWorktreeDetails } from './managed-worktree-details'
import { RepoWorktreeScans } from './repo-worktree-scans'
import { ResolvedWorktreeCatalog } from './resolved-worktree-catalog'
import { RuntimeManagedWorktreeQueries } from './runtime-managed-worktree-queries'
import {
  RuntimeResolvedWorktreeCache,
  type ResolvedWorktreeSnapshot
} from './runtime-resolved-worktree-cache'
import { runtimeVisibleRepos } from './runtime-visible-catalog'
import type { ResolvedWorktree } from './runtime-worktree-path-identity'
import type { ScopedWorktreeReads } from './scoped-worktree-row-resolution'
import { visibleWorktreeSnapshot } from './visible-worktree-snapshot'
import { workspaceAsWorktreeRow } from './workspace-as-worktree-row'
import type {
  WORKSPACE_LOOKUPS_API,
  WorkspaceLookups as Lookups,
  WorkspaceLookupsDeps
} from './workspace-lookups-contract'

type Service = OrcaRuntimeService

const DEFAULT_WORKTREE_LIST_LIMIT = 200

export class WorkspaceLookupsPart implements Lookups, RuntimeApi<typeof WORKSPACE_LOOKUPS_API> {
  readonly resolvedWorktrees = new RuntimeResolvedWorktreeCache()
  readonly repoScans = new RepoWorktreeScans({
    getStore: () => this.deps.host.store,
    requireStore: () => this.deps.host.requireStore()
  })
  readonly worktreeCatalog = new ResolvedWorktreeCatalog(
    { getStore: () => this.deps.host.store, requireStore: () => this.deps.host.requireStore() },
    this.repoScans,
    this.resolvedWorktrees
  )
  readonly workspaceSelectors = new WorkspaceSelectorLookup(
    {
      getStore: () => this.deps.host.store,
      validateExplicitWorktreeId: (selector) =>
        this.getValidatedExplicitWorktreeIdSelector(selector),
      listResolvedWorktrees: () => this.listResolvedWorktrees()
    },
    this.worktreeCatalog,
    this.repoScans,
    this.resolvedWorktrees
  )
  readonly workspaceSelection = new RuntimeWorkspaceSelection({
    getStore: () => this.deps.host.store,
    resolveCandidate: (...args) => this.workspaceSelectors.resolveWorkspace(...args),
    folderToWorktree: (folder) => this.folderWorkspaceToResolvedWorktree(folder),
    floatingToWorktree: (path) => this.floatingWorkspaceToResolvedWorktree(path)
  })
  readonly managedWorktreeQueries = new RuntimeManagedWorktreeQueries({
    getStore: () => this.deps.host.store,
    listResolved: () => this.listResolvedWorktrees(),
    resolveRepo: (selector) => this.resolveRepoSelector(selector),
    selectRepos: (selector) => this.workspaceSelectors.selectRepos(selector),
    // listDetected prunes metadata, so its scans carry the pre-scan hygiene claim.
    scanRepo: (repo) => this.worktreeCatalog.listRepo(repo, undefined, { claimsHygiene: true }),
    listKnownHostIds: () => this.deps.records.terminalHostScope.knownHostIds()
  })

  private readonly terminalTargets = new TerminalWorkspaceTargets({
    getStore: () => this.deps.host.store,
    selection: this.workspaceSelection,
    folderToWorktree: (folder) => this.folderWorkspaceToResolvedWorktree(folder),
    resolveGitWorktree: (...args) => this.resolveGitWorktreeSelector(...args),
    showWorktree: (selector, hostId) => this.showManagedWorktree(selector, hostId)
  })
  private readonly reviewCheckouts = new HostedReviewCheckouts({
    requireStore: () => this.deps.host.requireStore(),
    resolveRepo: (selector) => this.resolveRepoSelector(selector),
    resolveGitWorktree: (selector) => this.resolveGitWorktreeSelector(selector)
  })
  private readonly agentEnvironment: WorkspaceAgentEnvironment
  private readonly explicitIds: ExplicitWorktreeIds
  private readonly references: ReturnType<typeof createLazyWorkspaceReferenceQueries>

  constructor(private readonly deps: WorkspaceLookupsDeps) {
    this.explicitIds = new ExplicitWorktreeIds(deps)
    this.agentEnvironment = new WorkspaceAgentEnvironment(deps.host, {
      resolveRepo: (selector) => this.resolveRepoSelector(selector),
      resolveGitWorktree: (selector) => this.resolveGitWorktreeSelector(selector)
    })
    this.references = createLazyWorkspaceReferenceQueries({
      runtime: deps.host.service,
      store: () => deps.host.requireStore(),
      cachedWorktrees: () => this.resolvedWorktrees.peek()?.worktrees,
      scanWorktrees: () => this.listResolvedWorktrees(),
      resolveRepo: (selector) => this.resolveRepoSelector(selector),
      getOrchestrationDbIfAvailable: () => deps.orchestration.getOrchestrationDbIfAvailable(),
      openAgentSessionRecordStore: () => deps.host.openAgentSessionRecordStore(),
      listRepos: () => this.listRepos()
    })
  }

  // Repositories.
  listRepos(): Repo[] {
    return this.deps.host.store?.getRepos() ?? []
  }

  /** Exclude retained migration sources from client listings. */
  listVisibleRepos(): Repo[] {
    return runtimeVisibleRepos(this.deps.host.store)
  }

  readonly resolveRepoSelector: Lookups['resolveRepoSelector'] = (selector) =>
    this.workspaceSelectors.resolveRepo(selector)
  readonly resolveRepoSelectorForConnection: Lookups['resolveRepoSelectorForConnection'] = (
    ...args
  ) => this.managedWorktreeQueries.resolveRepoForConnection(...args)

  // Every worktree known here, and the caches they are read from.
  async listResolvedWorktrees(): Promise<ResolvedWorktree[]> {
    return (await this.listResolvedWorktreeSnapshot()).worktrees
  }

  listResolvedWorktreeSnapshot(): Promise<ResolvedWorktreeSnapshot> {
    return this.worktreeCatalog.snapshot()
  }

  async getResolvedWorktreeMap(): Promise<Map<string, ResolvedWorktree>> {
    return new Map((await this.listResolvedWorktrees()).map((worktree) => [worktree.id, worktree]))
  }

  visibleResolvedWorktreeSnapshot(
    snapshot: ResolvedWorktreeSnapshot,
    sourceDefaultsSupported?: boolean,
    includeSidebarHidden?: boolean
  ): ResolvedWorktreeSnapshot {
    return visibleWorktreeSnapshot(this.deps.host.store, this.managedWorktreeQueries, snapshot, {
      sourceDefaultsSupported,
      includeSidebarHidden
    })
  }

  readonly readAgentWorkerWorkspaces: Service['readAgentWorkerWorkspaces'] = (botIds) =>
    this.worktreeCatalog.readAgentWorkerWorkspaces(botIds)
  readonly readAgentWorkspaceSet: Service['readAgentWorkspaceSet'] = (botId) =>
    this.worktreeCatalog.readAgentWorkspaceSet(botId)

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

  invalidateSshWorktreeScanCache(targetId: string): void {
    // SSH repos answer from stored rows and own no Git observation here; only projections go stale.
    if (this.listRepos().some((repo) => getRepoSshConnectionId(repo) === targetId)) {
      this.invalidateResolvedWorktreeCache()
    }
  }

  // Worktrees as clients see them.
  listManagedWorktrees(
    repoSelector?: string,
    limit = DEFAULT_WORKTREE_LIST_LIMIT,
    sourceDefaultsSupported = true
  ): ReturnType<Service['listManagedWorktrees']> {
    return this.managedWorktreeQueries.list(repoSelector, limit, sourceDefaultsSupported)
  }

  async listDetectedManagedWorktrees(
    repoSelector: string,
    connectionId?: string | null,
    sourceDefaultsSupported?: boolean,
    acceptRepoCatalogKind?: boolean
  ): Promise<DetectedWorktreeListResult> {
    return this.listDetectedWorktreesForResolvedRepo(
      await this.resolveRepoSelectorForConnection(repoSelector, connectionId),
      sourceDefaultsSupported,
      acceptRepoCatalogKind
    )
  }

  readonly listDetectedWorktreesForResolvedRepo: Lookups['listDetectedWorktreesForResolvedRepo'] = (
    ...args
  ) => this.managedWorktreeQueries.listDetected(...args)
  readonly listRetiredWorktreeNames: Service['listRetiredWorktreeNames'] = (repoSelector) =>
    this.managedWorktreeQueries.listRetiredNames(repoSelector)
  readonly isRuntimeWorktreeVisible: Lookups['isRuntimeWorktreeVisible'] = (...args) =>
    this.managedWorktreeQueries.isVisible(...args)
  readonly buildRuntimeVisibilitySourceMatchersByRepoId: Lookups['buildRuntimeVisibilitySourceMatchersByRepoId'] =
    (...args) => this.managedWorktreeQueries.buildVisibilityMatchers(...args)

  async showManagedWorktree(
    selector: string,
    requiredHostId?: ExecutionHostId,
    options: { matchFolders?: boolean } = {}
  ) {
    const worktree = await this.resolveWorkspaceSelector(selector, {
      requiredHostId,
      matchFolders: options.matchFolders
    })
    return managedWorktreeDetails(this.deps.host.store, worktree)
  }

  listCrossStoreLineage(): ReturnType<Service['listCrossStoreLineage']> {
    return this.deps.host.store?.getAllCrossStoreWorkspaceLineage?.() ?? {}
  }

  isWorkspaceNotificationMuted(workspaceId: string): boolean {
    const { store } = this.deps.host
    if (!store) {
      return false
    }
    return isWorkspaceNotificationMuted(
      {
        store,
        resolvedWorktrees: this.resolvedWorktrees.peek()?.worktrees ?? null,
        cachedGitRows: (repo) => this.repoScans.cachedSuccess(repo, 'notification')?.worktrees
      },
      workspaceId
    )
  }

  // The workspace a selector names.
  readonly resolveWorkspaceSelector: Lookups['resolveWorkspaceSelector'] = (...args) =>
    this.workspaceSelection.resolve(...args)
  readonly resolveGitWorktreeSelector: Lookups['resolveGitWorktreeSelector'] = (...args) =>
    this.workspaceSelectors.resolveGitWorktree(...args)

  readonly resolveManagedFolderWorkspace: Service['resolveManagedFolderWorkspace'] = (...args) =>
    managedFolderWorkspace(this.deps.host.requireStore(), ...args)
  readonly getValidatedExplicitWorktreeIdSelector: Lookups['getValidatedExplicitWorktreeIdSelector'] =
    (selector) => this.explicitIds.validated(selector)
  readonly getExplicitSessionWorktreeIdSelector: Lookups['getExplicitSessionWorktreeIdSelector'] = (
    selector
  ) => this.explicitIds.sessionKeyOf(selector)

  getKnownWorktreeIdForPty(ptyId: string): string | null {
    return this.deps.records.ptysById.get(ptyId)?.worktreeId ?? null
  }

  readonly resolveWorkspaceIdentity: Lookups['resolveWorkspaceIdentity'] = (worktreeId, hostHint) =>
    workspaceIdentityFor(worktreeId, hostHint, () => {
      const partition = this.deps.sessions().findSessionHostId(worktreeId)
      return partition ? executionHostOfPartition(partition) : null
    })

  floatingWorkspaceToResolvedWorktree(path: string): ResolvedWorktree {
    return workspaceAsWorktreeRow(floatingWorkspaceToWorktree(path))
  }

  folderWorkspaceToResolvedWorktree(folder: FolderWorkspace): ResolvedWorktree {
    return workspaceAsWorktreeRow(folderWorkspaceToWorktree(folder))
  }

  // Where a terminal or an agent starts in it.
  readonly resolveFloatingWorkspacePath = (): Promise<string> => this.terminalTargets.floatingPath()
  readonly resolveTerminalWorkspaceLaunchScope: Lookups['resolveTerminalWorkspaceLaunchScope'] = (
    ...args
  ) => this.terminalTargets.scopeOf(...args)
  readonly resolveManagedTerminalWorkspaceTarget: Service['resolveManagedTerminalWorkspaceTarget'] =
    (...args) => this.terminalTargets.managedTargetOf(...args)

  /**
   * Where a terminal workspace is, for every kind one can be: a git worktree, a folder workspace,
   * or the floating sentinel. This is the general answer — `id` and `path` are resolved the same
   * way for all three — so a caller that reads only those must ask for this rather than demand a
   * worktree record it never reads and lose the floating workspace to a `selector_not_found`.
   */
  async showTerminalWorkspaceLaunchScope(
    worktreeSelector: string
  ): ReturnType<Service['showTerminalWorkspaceLaunchScope']> {
    return await this.resolveTerminalWorkspaceLaunchScope(worktreeSelector)
  }

  /**
   * The git worktree record behind a terminal workspace. Refuses the floating sentinel, which has
   * no such record — callers that only need to address the workspace want the scope above instead.
   */
  async showManagedTerminalWorkspace(
    worktreeSelector: string,
    requiredHostId?: ExecutionHostId,
    reads?: ScopedWorktreeReads
  ): Promise<ResolvedWorktree> {
    const { managedWorktree } = await this.resolveManagedTerminalWorkspaceTarget(
      worktreeSelector,
      requiredHostId,
      true,
      reads
    )
    if (!managedWorktree) {
      throw new Error('selector_not_found')
    }
    return managedWorktree
  }

  readonly getAgentLaunchPlatformForWorkspace: Lookups['getAgentLaunchPlatformForWorkspace'] = (
    scope
  ) => this.agentEnvironment.platformOf(scope)
  readonly resolveProjectRuntimeForWorktree: Service['resolveProjectRuntimeForWorktree'] = (
    worktreeId
  ) => this.agentEnvironment.projectRuntimeOf(worktreeId)
  readonly resolveAgentDetectionHost: Service['resolveAgentDetectionHost'] = (...args) =>
    this.agentEnvironment.detectionHostOf(...args)
  readonly detectProjectLaunchContext: Service['detectProjectLaunchContext'] = (...args) =>
    this.agentEnvironment.projectLaunch.detect(...args)

  // Files, references and hosted reviews of a workspace.
  readonly resolveRuntimeWorkspacePath: Lookups['resolveRuntimeWorkspacePath'] = (workspaceId) =>
    this.deps.commands().runtimeFileTargets.resolveWorkspacePath(workspaceId)
  readonly createRuntimeWorkspacePathResolver: Lookups['createRuntimeWorkspacePathResolver'] = () =>
    this.deps.commands().runtimeFileTargets.createWorkspacePathResolver()
  readonly resolveKnownWorkspaceFileTarget: Lookups['resolveKnownWorkspaceFileTarget'] = (
    ...args
  ) => this.deps.commands().workspaceFileTargets.resolveKnown(...args)
  readonly peekPublishedWorkspaceFileTarget: Service['peekPublishedWorkspaceFileTarget'] = (
    request
  ) => this.deps.commands().workspaceFileTargets.peekPublished(request)
  readonly listWorkspaceReferences: Service['listWorkspaceReferences'] = (selector, cwd) =>
    this.references.list(selector, cwd)
  readonly findWorkspaceReferences: Service['findWorkspaceReferences'] = (params) =>
    this.references.find(params)

  readonly resolveHostedReviewTarget: Lookups['resolveHostedReviewTarget'] = (args) =>
    this.reviewCheckouts.targetOf(args)
  readonly getHostedReviewExecutionOptions: Lookups['getHostedReviewExecutionOptions'] = (
    repo,
    admissionTier
  ) => this.reviewCheckouts.executionOptions(repo, admissionTier)
  readonly getLocalGitExecutionOptionArgs: Lookups['getLocalGitExecutionOptionArgs'] = (repo) =>
    this.reviewCheckouts.localGitOptionArgs(repo)
}
