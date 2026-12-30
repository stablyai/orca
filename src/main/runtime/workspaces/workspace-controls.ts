import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { readUnattendedSetupTrustContext } from '../../workspace-hooks/effective-hook-config'
import { RuntimeWorkspaceArchive } from './archive/runtime-workspace-archive'
import type { RuntimeWorktreeRemovalTarget } from './catalog/runtime-worktree-selection'
import { RuntimeProvisionedWorkspaceAdoption } from './creation/runtime-provisioned-workspace-adoption'
import { ManagedWorktreeMetadataUpdates } from './metadata/managed-worktree-metadata-updates'
import { RuntimeWorktreeReviewBase } from './metadata/runtime-worktree-review-base'
import type { RuntimeWorkspacesDeps } from './runtime-workspaces-contract'
import { ManagedWorktreeActivation } from './startup/managed-worktree-activation'
import { ProvisionedTabLayout } from './startup/provisioned-tab-layout'

/** What these controllers ask of the part that owns them. */
type WorkspaceActions = {
  wakeVm(worktreeId: string): Promise<unknown>
  resolveRemovalTarget(
    selector: string,
    hostId?: ExecutionHostId
  ): Promise<RuntimeWorktreeRemovalTarget>
}

export type WorkspaceControls = {
  activation: ManagedWorktreeActivation
  provisionedTabs: ProvisionedTabLayout
  metadataUpdates: ManagedWorktreeMetadataUpdates
  reviewBase: RuntimeWorktreeReviewBase
  provisionedAdoption: RuntimeProvisionedWorkspaceAdoption
  workspaceArchive: RuntimeWorkspaceArchive
}

export function createWorkspaceControls(
  deps: RuntimeWorkspacesDeps,
  actions: WorkspaceActions
): WorkspaceControls {
  return {
    activation: createActivation(deps, actions),
    provisionedTabs: createProvisionedTabs(deps),
    metadataUpdates: createMetadataUpdates(deps),
    reviewBase: new RuntimeWorktreeReviewBase({
      getStore: () => deps.host.store,
      resolveRepoSelector: (selector) => deps.catalog.resolveRepoSelector(selector)
    }),
    provisionedAdoption: createProvisionedAdoption(deps),
    workspaceArchive: createWorkspaceArchive(deps, actions)
  }
}

function createActivation(
  { window, host, catalog, events, tabs, restoredPanes, resume }: RuntimeWorkspacesDeps,
  actions: WorkspaceActions
): ManagedWorktreeActivation {
  return new ManagedWorktreeActivation(
    {
      assertGraphReady: () => window.graphAuthority.assertReady(),
      getStore: () => host.store,
      resolveWorktree: (selector) => catalog.resolveGitWorktreeSelector(selector),
      wakeWorkspaceVm: (worktreeId) => actions.wakeVm(worktreeId),
      notifyWorktreesChanged: (repoId) => events.notifyWorktreesChanged(repoId),
      hasAuthoritativeWindow: () => window.hasAuthoritativeWindow(),
      refreshPhoneTabs: async (worktreeId) => {
        tabs.hydrateHeadlessMobileSessionTabsFromWorkspaceSession(worktreeId, {
          allowAttachedWindow: true
        })
        await tabs.refreshMobileSessionPtyRecords()
        tabs.notifyMobileSessionTabsChanged(worktreeId)
      },
      queueSleepingAgentWake: (worktreeId) => resume.queueSleepingAgentWake(worktreeId),
      mainHoldsSleptPane: (worktreeId, paneKey) =>
        restoredPanes.mainHoldsSleptPane(worktreeId, paneKey)
    },
    events.workspaceNavigation
  )
}

function createProvisionedTabs({
  window,
  records,
  layout,
  tabs
}: RuntimeWorkspacesDeps): ProvisionedTabLayout {
  return new ProvisionedTabLayout({
    applyLayoutCommand: (command) => layout.applyLayoutCommand(command),
    hasAuthoritativeWindow: () => window.hasAuthoritativeWindow(),
    applyHeadlessTabProps: (...args) => tabs.publishedHeadlessTabs.setProps(...args),
    getLivePty: (handle) => records.getLivePtyForHandle(handle)?.pty,
    tabIdOf: (pty) => records.paneOfPty(pty).tabId,
    getLiveLeaf: (handle) => records.getLiveLeafForHandle(handle).leaf
  })
}

function createMetadataUpdates({
  host,
  catalog,
  events,
  commands,
  projects
}: RuntimeWorkspacesDeps): ManagedWorktreeMetadataUpdates {
  return new ManagedWorktreeMetadataUpdates(
    {
      getStore: () => host.store,
      requireStore: () => host.requireStore(),
      resolveFolderWorkspace: (selector) => catalog.workspaceSelection.resolveFolder(selector),
      resolveGitTarget: (selector) => commands.resolveRuntimeGitTarget(selector),
      notifyFolderWorkspaceChanged: () => events.notifyFolderWorkspaceChanged()
    },
    {
      resolveWorktree: async (selector, readOnlyAdmission) => {
        if (!readOnlyAdmission) {
          return catalog.resolveGitWorktreeSelector(selector)
        }
        const candidate = await projects.worktreeLineage.resolveWorktreeParent(selector)
        if (candidate.type !== 'worktree') {
          throw new Error('selector_not_found')
        }
        return candidate.worktree
      },
      resolveParent: (selector, options) =>
        projects.worktreeLineage.resolveParent(selector, options),
      validateParent: (worktree, parent) =>
        projects.worktreeLineage.validateParent(worktree, parent),
      readStoreInstallationId: () => projects.worktreeLineage.readStoreInstallationId(),
      invalidateResolved: () => catalog.invalidateResolvedWorktreeCache(),
      invalidateScan: (repoId) => catalog.invalidateWorktreeScanCacheForRepo(repoId),
      notifyChanged: (repoId) => events.notifyWorktreesChanged(repoId),
      showWorktree: (selector) => catalog.showManagedWorktree(selector)
    }
  )
}

function createProvisionedAdoption({
  host,
  catalog,
  events,
  projects
}: RuntimeWorkspacesDeps): RuntimeProvisionedWorkspaceAdoption {
  return new RuntimeProvisionedWorkspaceAdoption({
    getStore: () => host.store,
    resolveRepoSelector: (selector) => catalog.resolveRepoSelector(selector),
    resolveLineage: (input, childRepo) =>
      projects.resolveLineageForWorktreeCreate(input, childRepo),
    recordLineage: (worktree, resolution) =>
      projects.recordCreatedWorktreeLineage(worktree, resolution),
    invalidateScan: (repoId) => {
      catalog.invalidateResolvedWorktreeCache()
      catalog.invalidateWorktreeScanCacheForRepo(repoId)
    },
    notifyWorktreesChanged: (repoId) => events.notifyWorktreesChanged(repoId),
    showManagedWorktree: (selector) => catalog.showManagedWorktree(selector)
  })
}

function createWorkspaceArchive(
  { host, catalog, events, commands, workspaceRemoval }: RuntimeWorkspacesDeps,
  actions: WorkspaceActions
): RuntimeWorkspaceArchive {
  return new RuntimeWorkspaceArchive({
    requireStore: () => host.requireStore(),
    resolveRemovalTarget: (selector, hostId) => actions.resolveRemovalTarget(selector, hostId),
    removeManagedWorktree: (selector, options) =>
      workspaceRemoval.managedRemoval.remove(selector, options),
    getLocalGitExecutionOptionArgs: (repo) => catalog.getLocalGitExecutionOptionArgs(repo),
    readSetupTrust: () => readUnattendedSetupTrustContext(commands, catalog),
    invalidateScan: (repoId) => {
      catalog.invalidateResolvedWorktreeCache()
      catalog.invalidateWorktreeScanCacheForRepo(repoId)
    },
    notifyWorktreesChanged: (repoId) => events.notifyWorktreesChanged(repoId),
    showManagedWorktree: (selector, hostId) => catalog.showManagedWorktree(selector, hostId),
    emitWorktreeLifecycle: (event) => events.emitWorktreeLifecycle(event)
  })
}
