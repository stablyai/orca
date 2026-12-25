import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type { RuntimeClientEvent } from '#shared/remote-runtime/session-graph/runtime-client-events'
import { ORCA_SIDEBAR_INPUTS_IS_MAIN } from '#shared/sidebar-list/feed/sidebar-inputs-switch'
import type { Tab } from '#shared/workspace-layout/tab-groups/tab-types'
import type { WorkspaceSleepNotice } from '#shared/workspace/lifecycle/workspace-sleep'
import type { RemoveWorktreeResult } from '#shared/worktree/create-types'
import { botMemoryEditorSave } from '../../bots/soul-memory/bot-memory-editor-save'
import { botsRootFolder, localBotHomeFilesystem } from '../../bots/workspaces/bot-home'
import type { RuntimeApi } from '../parts/part-api'
import type { RuntimePreservedBranchCleanup } from '../repositories/runtime-preserved-branch-cleanup'
import { RuntimeRemoteFetchController } from '../repositories/runtime-remote-fetch-controller'
import type { RuntimeWorkspaceArchive } from './archive/runtime-workspace-archive'
import type {
  RemoveManagedWorktreeOptions,
  RuntimeWorktreeRemovalTarget
} from './catalog/runtime-worktree-selection'
import type { RuntimeProvisionedWorkspaceAdoption } from './creation/runtime-provisioned-workspace-adoption'
import { prefetchRuntimeWorktreeCreateBase } from './creation/runtime-worktree-create-base-prefetch'
import { WorkspaceLifecycleQueue } from './lifecycle/workspace-lifecycle-queue'
import type { ManagedWorktreeMetadataUpdates } from './metadata/managed-worktree-metadata-updates'
import { persistRuntimeManagedWorktreeSortOrder } from './metadata/runtime-managed-worktree-metadata'
import { RuntimeWorktreeBaseReconciliation } from './metadata/runtime-worktree-base-reconciliation'
import type { RuntimeWorktreeReviewBase } from './metadata/runtime-worktree-review-base'
import { watchUnreadStateWrites } from './metadata/unread-state-writes'
import { countUnreadWorkspaces } from './metadata/unread-workspace-count'
import type { RuntimeNestedWorktreeRemoval } from './removal/runtime-nested-worktree-removal'
import {
  resolveRuntimeWorktreeRemovalTarget,
  type ResolveWorktreeRemovalTargetOptions
} from './removal/runtime-worktree-removal-target'
import type {
  RUNTIME_WORKSPACES_API,
  RuntimeWorkspaces,
  RuntimeWorkspacesDeps
} from './runtime-workspaces-contract'
import { RecipeWorkspaceRemovals } from './sleep/recipe-workspace-removals'
import type { WorkspaceSleepPlatform } from './sleep/workspace-sleep-platform'
import { WorkspaceSleepCoordinator } from './sleep/workspace-sleep-runtime'
import type { ManagedWorktreeActivation } from './startup/managed-worktree-activation'
import type { ProvisionedTabLayout } from './startup/provisioned-tab-layout'
import { createWorkspaceControls } from './workspace-controls'

export class RuntimeWorkspacesPart
  implements RuntimeWorkspaces, RuntimeApi<typeof RUNTIME_WORKSPACES_API>
{
  // Why: create and drift probes must share one fetch/freshness owner.
  readonly remoteFetches = new RuntimeRemoteFetchController()
  // Switch point: only a build where main produces the sidebar's inputs queues lifecycle commands.
  readonly workspaceLifecycle = ORCA_SIDEBAR_INPUTS_IS_MAIN ? new WorkspaceLifecycleQueue() : null
  readonly workspaceSleepPlatform: WorkspaceSleepPlatform | null
  readonly workspaceSleep: WorkspaceSleepCoordinator
  readonly provisionedTabs: ProvisionedTabLayout
  readonly metadataUpdates: ManagedWorktreeMetadataUpdates

  private readonly worktreeBaseReconciliation = new RuntimeWorktreeBaseReconciliation(
    this.remoteFetches,
    () => this.deps.window.notifier
  )
  private readonly recipeRemovals = new RecipeWorkspaceRemovals(
    this.workspaceLifecycle,
    () => this.workspaceSleep
  )
  private readonly activation: ManagedWorktreeActivation
  private readonly reviewBase: RuntimeWorktreeReviewBase
  private readonly provisionedAdoption: RuntimeProvisionedWorkspaceAdoption
  private readonly workspaceArchive: RuntimeWorkspaceArchive

  constructor(private readonly deps: RuntimeWorkspacesDeps) {
    this.workspaceSleepPlatform = deps.host.inputs.workspaceSleepPlatform
    this.workspaceSleep = new WorkspaceSleepCoordinator(deps.host.service)
    const controls = createWorkspaceControls(deps, {
      wakeVm: (worktreeId) => this.wakeWorkspaceVm(worktreeId),
      resolveRemovalTarget: (...args) => this.resolveWorktreeRemovalTarget(...args)
    })
    this.activation = controls.activation
    this.provisionedTabs = controls.provisionedTabs
    this.metadataUpdates = controls.metadataUpdates
    this.reviewBase = controls.reviewBase
    this.provisionedAdoption = controls.provisionedAdoption
    this.workspaceArchive = controls.workspaceArchive
  }

  // Automations look a repository up here: the commands part is full and cannot name projects itself.
  readonly showRepo: RuntimeWorkspaces['showRepo'] = (...args) =>
    this.deps.projects.repositories.settings.show(...args)

  beforeEditorSave(path: string): Promise<((saved: string) => void) | null> {
    const { bots } = this.deps.bots
    return botMemoryEditorSave(path, {
      bots: () => bots.list(),
      botsRoot: botsRootFolder,
      fs: localBotHomeFilesystem,
      record: bots.memory
    })
  }

  setRecipeWorkspaceRemoval(...args: Parameters<RecipeWorkspaceRemovals['setHooks']>): void {
    this.recipeRemovals.setHooks(...args)
  }

  /** Throws when several recipe records claim the workspace, so nothing is destroyed on a guess. */
  ownsRecipeWorkspaceRemoval(...args: Parameters<RecipeWorkspaceRemovals['owns']>): boolean {
    return this.recipeRemovals.owns(...args)
  }

  removeRecipeWorkspace(
    ...args: Parameters<RecipeWorkspaceRemovals['remove']>
  ): ReturnType<RecipeWorkspaceRemovals['remove']> {
    return this.recipeRemovals.remove(...args)
  }

  /** The recipe environments a phone's delete sheet names, by workspace id, for one host. */
  describeRecipeWorkspaceEnvironments(
    hostId: string
  ): ReturnType<RecipeWorkspaceRemovals['describe']> {
    return this.recipeRemovals.describe(hostId)
  }

  /** Removes a workspace whose recipe VM this host provisioned. */
  removeRecipeWorkspaceVm<T>(
    worktreeId: string,
    hostId: string,
    options: { force: boolean; runHooks: boolean; allowFailedArchiveHook: boolean },
    remove: (destroyVm: <D>(destroy: () => Promise<D>) => Promise<D>) => Promise<T>
  ): Promise<T> {
    return this.recipeRemovals.removeVm(worktreeId, hostId, options, remove)
  }

  /** Sleeps workspaces on their own hosts, each through its lifecycle queue; the window follows.
   *  `admit` gets the last word on each of this host's chats, in its session lane. */
  sleepWorkspaces(
    ...args: Parameters<WorkspaceSleepCoordinator['sleep']>
  ): ReturnType<WorkspaceSleepCoordinator['sleep']> {
    return this.workspaceSleep.sleep(...args)
  }

  /** `worktree.sleep` from a phone or the CLI: this host's own workspace, its chats included. */
  async sleepManagedWorktree(
    worktreeSelector: string,
    opts: Parameters<WorkspaceSleepCoordinator['sleepOwnWorktree']>[1] = {}
  ): ReturnType<WorkspaceSleepCoordinator['sleepOwnWorktree']> {
    const worktree = await this.deps.catalog.resolveWorkspaceSelector(worktreeSelector)
    return this.workspaceSleep.sleepOwnWorktree(worktree.id, opts)
  }

  /** A project move's stop of a workspace's chats on this host, for one its Sleep could not reach. */
  stopLocalWorkspaceChats(
    worktreeId: string
  ): ReturnType<WorkspaceSleepCoordinator['stopOwnChats']> {
    return this.workspaceSleep.stopOwnChats(worktreeId)
  }

  /** The window or a phone opened the workspace: a sleep still running leaves its VM up. */
  noteWorkspaceReopened(worktreeId: string): void {
    this.workspaceSleep.noteReopened(worktreeId)
  }

  notifyWorkspaceSleep(notice: WorkspaceSleepNotice): void {
    this.deps.window.notifier?.workspaceSleepChanged?.(notice)
  }

  getTerminalSleepClientEventSnapshot(): RuntimeClientEvent[] {
    return this.deps.ptyHost.terminalLeases.sleepClientEvents()
  }

  /** The tabs the window last saved for one of this host's workspaces, desktop-only ones included. */
  savedTabsForWorktree(worktreeId: string): readonly Tab[] {
    const session = this.deps.host.store?.getWorkspaceSession?.(
      this.deps.sessions.sessionHostIdOf(worktreeId)
    )
    return session?.unifiedTabs?.[worktreeId] ?? []
  }

  /** Opening a workspace wakes its recipe VM, if this host holds one; resolves with the VM's record. */
  wakeWorkspaceVm(worktreeId: string): ReturnType<WorkspaceSleepCoordinator['wakeVm']> {
    return this.workspaceSleep.wakeVm(worktreeId)
  }

  /** The user's Suspend VM, serialised with any wake of the same VM. */
  suspendWorkspaceVm(worktreeId: string): Promise<void> {
    return this.workspaceSleep.suspendVm(worktreeId)
  }

  /** Where this workspace's recipe VM stands for a client about to reach its server. */
  workspaceVmState(
    worktreeId: string,
    recordSuspended: boolean
  ): ReturnType<WorkspaceSleepCoordinator['vmState']> {
    return this.workspaceSleep.vmState(worktreeId, recordSuspended)
  }

  /** Holds a client's open of this workspace until its recipe VM is up, or a later Sleep wins. */
  holdWorkspaceVmOpen(
    ...args: Parameters<WorkspaceSleepCoordinator['holdOpen']>
  ): ReturnType<WorkspaceSleepCoordinator['holdOpen']> {
    return this.workspaceSleep.holdOpen(...args)
  }

  activateManagedWorktree(
    ...args: Parameters<ManagedWorktreeActivation['activate']>
  ): ReturnType<ManagedWorktreeActivation['activate']> {
    return this.activation.activate(...args)
  }

  updateManagedWorktreeMeta(
    ...args: Parameters<ManagedWorktreeMetadataUpdates['update']>
  ): ReturnType<ManagedWorktreeMetadataUpdates['update']> {
    return this.metadataUpdates.update(...args)
  }

  countUnreadWorkspaces(): number {
    return countUnreadWorkspaces(this.deps.host.store)
  }

  onUnreadStateWritten(listener: () => void): () => void {
    return watchUnreadStateWrites(this.deps.host.store, listener)
  }

  persistManagedWorktreeSortOrder(
    orderedIds: string[],
    hostIds?: readonly string[]
  ): { updated: number } {
    const { host, catalog, events } = this.deps
    if (!host.store) {
      throw new Error('runtime_unavailable')
    }
    return persistRuntimeManagedWorktreeSortOrder({
      orderedIds,
      hostIds,
      store: host.store,
      invalidateResolved: () => catalog.invalidateResolvedWorktreeCache(),
      notifyChanged: (repoId, sortOrders) =>
        events.notifyWorktreesChanged(
          repoId,
          sortOrders
            ? { invalidateGitScans: false, sortOrderOnly: true, sortOrders }
            : { invalidateGitScans: false }
        )
    })
  }

  prefetchManagedWorktreeCreateBase(args: {
    repoSelector: string
    baseBranch?: string
  }): Promise<void> {
    return prefetchRuntimeWorktreeCreateBase({
      ...args,
      store: this.deps.host.store,
      resolveRepo: (selector) => this.deps.catalog.resolveRepoSelector(selector),
      remoteFetches: this.remoteFetches
    })
  }

  resolveManagedPrBase(
    ...args: Parameters<RuntimeWorktreeReviewBase['resolveForPullRequest']>
  ): ReturnType<RuntimeWorktreeReviewBase['resolveForPullRequest']> {
    return this.reviewBase.resolveForPullRequest(...args)
  }

  resolveManagedMrBase(
    ...args: Parameters<RuntimeWorktreeReviewBase['resolveForMergeRequest']>
  ): ReturnType<RuntimeWorktreeReviewBase['resolveForMergeRequest']> {
    return this.reviewBase.resolveForMergeRequest(...args)
  }

  clearOptimisticReconcileToken(worktreeId: string): void {
    this.worktreeBaseReconciliation.clearToken(worktreeId)
  }

  /** Null means unknown HEAD drift and permits dispatch; only confirmed staleness refuses. */
  async probeWorktreeDrift(worktreeSelector: string): Promise<{
    base: string
    behind: number
    recentSubjects: string[]
  } | null> {
    const { probeRuntimeWorktreeDrift } = await import('./metadata/runtime-worktree-drift-probe')
    return probeRuntimeWorktreeDrift({
      selector: worktreeSelector,
      store: this.deps.host.store ? this.deps.host.requireStore() : null,
      resolveWorktree: (selector) => this.deps.catalog.resolveGitWorktreeSelector(selector),
      resolveRemoteTrackingBase: (repoPath, base, options) =>
        this.remoteFetches.resolveRemoteTrackingBase(repoPath, base, options),
      fetchRemote: (repoPath, remote, options) =>
        this.remoteFetches.fetchRemoteWithCache(repoPath, remote, options)
    })
  }

  adoptManagedProvisionedRoot(
    ...args: Parameters<RuntimeProvisionedWorkspaceAdoption['adopt']>
  ): ReturnType<RuntimeProvisionedWorkspaceAdoption['adopt']> {
    return this.provisionedAdoption.adopt(...args)
  }

  archiveManagedWorktree(
    ...args: Parameters<RuntimeWorkspaceArchive['archive']>
  ): ReturnType<RuntimeWorkspaceArchive['archive']> {
    return this.workspaceArchive.archive(...args)
  }

  restoreArchivedWorktree(
    ...args: Parameters<RuntimeWorkspaceArchive['restore']>
  ): ReturnType<RuntimeWorkspaceArchive['restore']> {
    return this.workspaceArchive.restore(...args)
  }

  async resolveWorktreeRemovalTarget(
    worktreeSelector: string,
    requiredHostId?: ExecutionHostId,
    options?: ResolveWorktreeRemovalTargetOptions
  ): Promise<RuntimeWorktreeRemovalTarget> {
    const { host, catalog } = this.deps
    return resolveRuntimeWorktreeRemovalTarget({
      selector: worktreeSelector,
      store: host.store,
      rowDeps: () => catalog.worktreeCatalog.rowDeps(),
      validateSelector: (value) => catalog.getValidatedExplicitWorktreeIdSelector(value),
      matchWorktree: (value, rows, hostId) =>
        catalog.workspaceSelectors.matchWorktree(value, rows, undefined, hostId),
      resolveWorktree: (selector, hostId) => catalog.resolveGitWorktreeSelector(selector, hostId),
      requiredHostId,
      skipCheckoutGuard: options?.skipCheckoutGuard
    })
  }

  removeManagedWorktree(
    worktreeSelector: string,
    options?: RemoveManagedWorktreeOptions
  ): Promise<RemoveWorktreeResult & { warning?: string }> {
    return this.deps.workspaceRemoval.managedRemoval.remove(worktreeSelector, options)
  }

  finishInterruptedWorktreeRemovals(): void {
    this.deps.workspaceRemoval.interruptedRemovals.finishAll()
  }

  assertNoLiveChildWorker(targetIds: string | readonly string[], hostId?: ExecutionHostId): void {
    this.deps.workspaceRemoval.nestedWorktreeRemoval.assertNoLiveChildWorker(targetIds, hostId)
  }

  previewNestedManagedWorktreeRemoval(
    ...args: Parameters<RuntimeNestedWorktreeRemoval['preview']>
  ): ReturnType<RuntimeNestedWorktreeRemoval['preview']> {
    return this.deps.workspaceRemoval.nestedWorktreeRemoval.preview(...args)
  }

  removeManagedWorktreeWithNested(
    ...args: Parameters<RuntimeNestedWorktreeRemoval['remove']>
  ): ReturnType<RuntimeNestedWorktreeRemoval['remove']> {
    return this.deps.workspaceRemoval.nestedWorktreeRemoval.remove(...args)
  }

  async forceDeletePreservedBranch(
    ...args: Parameters<RuntimePreservedBranchCleanup['forceDelete']>
  ): ReturnType<RuntimePreservedBranchCleanup['forceDelete']> {
    return this.deps.workspaceRemoval.preservedBranchCleanup.forceDelete(...args)
  }
}
