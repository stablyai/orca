import { getRepoSshConnectionId } from '../../../shared/execution-host/execution-host'
import type { MobileBrowserTabOwnership } from '../session-tabs/restoration/mobile-browser-tab-ownership'
import { BrowserRpcRouting } from '../browser/client-pages/browser-rpc-routing'
import {
  ownsBrowserTabBarWorkspace,
  resolveBrowserHostWorkspaceSelector
} from '../browser/tabs/browser-host-workspaces'
import { readBrowserTabBar } from '../browser/tabs/browser-tab-listing'
import { getRuntimeBrowserPageRegistry } from '../browser/client-pages/runtime-browser-page-registry'
import { getBrowserHostLeaseRegistry } from '../browser-host/leases/browser-host-lease-registry-instance'
import { buildRuntimeClientBrowserTabs } from '../session-lifecycle/projection/build-runtime-client-browser-tabs'
import { HeadlessBrowserTabRows } from '../session-lifecycle/projection/headless-browser-tab-rows'
import { HeadlessBrowserTabReconciliation } from '../session-lifecycle/projection/reconcile-headless-mobile-session-browser-tabs'
import { SshRelayRecovery } from './ssh-relay-recovery'
import type { OrcaRuntimeWithTouchMobileSessionTabsForWorktree } from '../session-tabs/restoration/mobile-session-membership'
import type { OrcaRuntimeWithBuildHeadlessMobileSessionBrowserTabs } from '../session-lifecycle/projection/build-headless-mobile-session-browser-tabs'
import type { SshConnectionState } from '../../../shared/remote-runtime/ssh/ssh-types'
import { getPublicSshState } from '../hosts/platform-probe/public-ssh-state'
import type { AgentBrowserBridge } from '../../browser/agent-browser/agent-browser-bridge'
import type { BrowserBackend } from '../../browser/browser-backend'
import type { EmulatorBridge } from '../../emulator/emulator-bridge'
import { onMcpHostListSignInChanged } from '../../mcp-servers/mcp-host-list-sign-in'
// Keeps the host list's epoch following sign-ins while chat MCP launch code stays lazy.
import '../../mcp-servers/mcp-host-list-epoch-sync'
import { noteMcpHostListChanged } from '../../mcp-servers/mcp-host-list-changes'
import type { PullRequestChange } from '../../github/pull-requests/refresh/pull-request-changed-events'
import type { WorkspaceCleanupRunFinishedEvent } from '#shared/workspace-cleanup/workspace-cleanup-run'
import type { WorkspaceMetadataSet } from '#shared/worktree/metadata/workspace-metadata-set'
import type { AutomationsChangedPayload } from '#shared/remote-runtime/session-graph/runtime-client-events'
import type { RuntimeStore } from '../construction/runtime-store-contract'
import type { RuntimeWorktreeLifecycleEvent } from './lifecycle/worktree-lifecycle-event'
import { RuntimeWorkspaceNavigation } from './startup/runtime-workspace-navigation'
import { WorkspaceChangeNotices } from './catalog/workspace-change-notices'
import { RuntimeClientState } from '../client/runtime-client-state'
import type { ClosedTabReopenStack } from '../session-tabs/reopen/closed-tab-reopen-stack'
import { splitWorktreeIdForFilesystem } from '../../../shared/worktree/id'
import { rebasePathInsideRoot } from '../../../shared/file-access/cross-platform-path'

export abstract class OrcaRuntimeWithNotifySshStateChanged extends RuntimeClientState {
  protected abstract readonly closedTabs: ClosedTabReopenStack
  readonly workspaceChanges = new WorkspaceChangeNotices({
    getNotifier: () => this.notifier,
    emitClientEvent: (event) => this.emitClientEvent(event),
    getRepos: () => this.store?.getRepos() ?? [],
    repoScans: this.repoScans,
    invalidateWorktreeListing: () => this.invalidateResolvedWorktreeCache(),
    automationsChanged: () => this.botChangeNotices.changed({ kinds: ['automations'] }),
    projectsChanged: () => this.notifyProjectBoundBotMcpScopesChanged()
  })

  protected readonly workspaceNavigation = new RuntimeWorkspaceNavigation({
    getNotifier: () => this.notifier,
    emitClientEvent: (event) => this.emitClientEvent(event)
  })

  // A sign-in finishing, failing to start or getting lost changes a row outside mcpServers.* calls.
  protected readonly stopMcpServerSignInWatch = onMcpHostListSignInChanged((meta) =>
    this.notifyMcpServersChanged(meta)
  )

  protected abstract hydrateHeadlessMobileSessionTabsFromWorkspaceSession(
    ...args: Parameters<
      OrcaRuntimeWithTouchMobileSessionTabsForWorktree['hydrateHeadlessMobileSessionTabsFromWorkspaceSession']
    >
  ): ReturnType<
    OrcaRuntimeWithTouchMobileSessionTabsForWorktree['hydrateHeadlessMobileSessionTabsFromWorkspaceSession']
  >

  protected abstract refreshMobileSessionPtyRecords(
    ...args: Parameters<
      OrcaRuntimeWithBuildHeadlessMobileSessionBrowserTabs['refreshMobileSessionPtyRecords']
    >
  ): ReturnType<
    OrcaRuntimeWithBuildHeadlessMobileSessionBrowserTabs['refreshMobileSessionPtyRecords']
  >

  protected abstract readonly mobileBrowserTabs: MobileBrowserTabOwnership

  private readonly sshRelayRecovery = new SshRelayRecovery({
    getRepos: () => this.store?.getRepos() ?? [],
    listSessionWorktreeIds: () => [
      ...this.getKnownWorkspaceSessionWorktreeIds(),
      ...this.mobileSessionTabsByWorktree.keys()
    ],
    hydrateRuntimeOwnedTabs: (worktreeId) =>
      this.hydrateHeadlessMobileSessionTabsFromWorkspaceSession(worktreeId, {
        allowAttachedWindow: true,
        onlyRuntimeOwnedTerminals: true
      }),
    refreshPtyRecords: () => this.refreshMobileSessionPtyRecords(),
    publishTabs: (worktreeId) => this.sessionTabsPublication.publishNow(worktreeId),
    refreshRestoredOrchestrationAuthority: (targetId) =>
      this.refreshRestoredOrchestrationAuthority(targetId),
    reconcileLegacyWorkerTerminals: (connectionId) =>
      this.reconcileLegacyWorkerTerminals({
        connectionId,
        materializeRenderer: this.notifier !== null
      })
  })

  protected readonly headlessBrowserTabRows = new HeadlessBrowserTabRows({
    getOffscreenBackend: () => this.offscreenBrowserBackend,
    getAgentBridge: () => this.agentBrowserBridge,
    hasAuthoritativeWindow: () => this.hasAuthoritativeWindow(),
    getRendererOwnedPageIds: (worktreeId) =>
      this.mobileBrowserTabs.rendererOwnedPageIds(worktreeId),
    listUnstartedServeTabs: (worktreeId) => this.serveBrowserTabs.listUnstarted(worktreeId),
    listClientHostedTabs: (worktreeId) =>
      buildRuntimeClientBrowserTabs(
        getRuntimeBrowserPageRegistry(this).pagesOf(worktreeId),
        getBrowserHostLeaseRegistry(this)
      ),
    getWorkspaceSession: (worktreeId) => this.getWorkspaceSessionForWorktree(worktreeId)
  })

  protected readonly headlessBrowserTabs = new HeadlessBrowserTabReconciliation(
    this.headlessBrowserTabRows,
    {
      hasOffscreenBackend: () => Boolean(this.offscreenBrowserBackend),
      hasAuthoritativeWindow: () => this.hasAuthoritativeWindow(),
      getAcceptedRendererIdentityKeys: (snapshot) =>
        this.mobileBrowserTabs.acceptedRendererTabKeys(snapshot),
      isRendererOwnedTab: (snapshot, tab) => this.mobileBrowserTabs.isRendererOwned(snapshot, tab),
      storeSnapshot: (worktreeId, snapshot) => this.storeMobileSessionSnapshot(worktreeId, snapshot)
    }
  )

  readonly browserRpcRouting = new BrowserRpcRouting({
    registryOwner: this,
    pageAliases: {
      getAgentBrowserBridge: () => this.agentBrowserBridge,
      getRuntimeBrowserPageRegistry: () => getRuntimeBrowserPageRegistry(this),
      resolveWorkspaceSelector: (selector) =>
        resolveBrowserHostWorkspaceSelector(
          selector,
          (s) => this.resolveWorkspaceSelector(s),
          this.mobileSessionTabsByWorktree
        ),
      readBrowserTabBar: (worktreeId) =>
        readBrowserTabBar(this.mobileSessionTabsByWorktree, worktreeId, (id) =>
          ownsBrowserTabBarWorkspace(this.store, id)
        )
    },
    resolveWorkspace: (selector) => this.workspaceSelection.resolveForBrowser(selector),
    resolveExecutionHost: (worktree) =>
      this.resolveBrowserNetworkExecutionHostForWorktree(worktree),
    showsPagesHere: () => this.hasAuthoritativeWindow() || Boolean(this.offscreenBrowserBackend)
  })

  protected get agentBrowserBridge(): AgentBrowserBridge | null {
    return this.browserHostBindings.agentBridge
  }

  protected get offscreenBrowserBackend(): BrowserBackend | null {
    return this.browserHostBindings.offscreenBackend
  }

  setAgentBrowserBridge(bridge: AgentBrowserBridge | null): void {
    this.browserHostBindings.setAgentBridge(bridge)
  }

  setAgentBrowserBridgeLoader(loader: (() => Promise<AgentBrowserBridge>) | null): void {
    this.browserHostBindings.setAgentBridgeLoader(loader)
  }

  getAgentBrowserBridge(): AgentBrowserBridge | null {
    return this.browserHostBindings.agentBridge
  }

  ensureAgentBrowserBridge(): Promise<AgentBrowserBridge | null> {
    return this.browserHostBindings.ensureAgentBridge()
  }

  setOffscreenBrowserBackend(backend: BrowserBackend | null): void {
    this.browserHostBindings.offscreenBackend = backend
  }

  getOffscreenBrowserBackend(): BrowserBackend | null {
    return this.browserHostBindings.offscreenBackend
  }

  setEmulatorBridge(bridge: EmulatorBridge | null): void {
    this.emulatorBinding.set(bridge)
  }

  setEmulatorBridgeLoader(loader: () => Promise<EmulatorBridge>): void {
    this.emulatorBinding.setLoader(loader)
  }

  getEmulatorBridge(): EmulatorBridge | null {
    return this.emulatorBinding.get()
  }

  ensureEmulatorBridge(): Promise<EmulatorBridge | null> {
    return this.emulatorBinding.ensure()
  }

  // Why: browser profiles change in main's session registry, outside runtime methods.
  notifyBrowserProfilesChanged(): void {
    this.notifier?.browserProfilesChanged?.()
    this.emitClientEvent({ type: 'browserProfilesChanged' })
  }

  // Main SSH handlers bypass runtime methods, so they need a client-event entrypoint.
  notifySshStateChanged(targetId: string, state: SshConnectionState): void {
    this.sshRelayRecovery.supersede(targetId)
    this.invalidateSshWorktreeScanCache(targetId)
    if (state.status !== 'connected') {
      this.legacyWorkerRecovery.cancelScope(`ssh:${targetId}`)
    }
    this.emitClientEvent({ type: 'sshStateChanged', targetId, state: getPublicSshState(state)! })
  }

  notifySshRelayReady(targetId: string): void {
    this.sshRelayRecovery.start(targetId)
  }

  invalidateSshWorktreeScanCache(targetId: string): void {
    // SSH repos answer from stored rows and own no Git observation here; only projections go stale.
    const repos = this.store?.getRepos() ?? []
    if (repos.some((repo) => getRepoSshConnectionId(repo) === targetId)) {
      this.resolvedWorktrees.invalidateResolved()
    }
  }

  /** Where this host puts worktrees, for the free-disk figure placement reads; unset reads home. */
  readWorktreeRoot(): string | undefined {
    return this.store?.getSettings?.().workspaceDir || undefined
  }

  notifyWorktreesChanged(...args: Parameters<WorkspaceChangeNotices['notifyWorktreesChanged']>) {
    this.workspaceChanges.notifyWorktreesChanged(...args)
  }

  publishWorkspaceMetadataSet(set: WorkspaceMetadataSet): void {
    this.workspaceChanges.publishWorkspaceMetadataSet(set)
  }

  protected notifyReposChanged(): void {
    this.workspaceChanges.notifyReposChanged()
  }

  notifyAutomationsChanged(payload?: AutomationsChangedPayload): void {
    this.workspaceChanges.notifyAutomationsChanged(payload)
  }

  /** The cleanup runner finished a run on this host; clients may toast. */
  notifyWorkspaceCleanupRunFinished(run: WorkspaceCleanupRunFinishedEvent['run']): void {
    this.workspaceChanges.notifyWorkspaceCleanupRunFinished(run)
  }

  notifyBranchRenamed(repoId: string): void {
    this.workspaceChanges.notifyBranchRenamed(repoId)
  }

  notifyWorktreeFolderRenamed(repoId: string, oldWorktreeId: string, newWorktreeId: string): void {
    this.clientSessionTabSelections.migrateWorktree(oldWorktreeId, newWorktreeId)
    this.workspaceChanges.notifyWorktreeFolderRenamed(repoId, oldWorktreeId, newWorktreeId)
    const oldRoot = splitWorktreeIdForFilesystem(oldWorktreeId)?.worktreePath
    const newRoot = splitWorktreeIdForFilesystem(newWorktreeId)?.worktreePath
    // The workspace keeps its reopen list, with paths under the new folder.
    this.closedTabs.rename(oldWorktreeId, newWorktreeId, (path) =>
      oldRoot && newRoot ? (rebasePathInsideRoot(path, oldRoot, newRoot) ?? path) : path
    )
  }

  notifyFolderWorkspaceChanged(): void {
    this.workspaceChanges.notifyFolderWorkspaceChanged()
  }

  notifyWorktreesChangedForRemoteClients(repoId: string): void {
    this.workspaceChanges.notifyWorktreesChangedForRemoteClients(repoId)
  }

  /** A background removal started or ended; callers invalidate Git scans separately when Git mutated. */
  publishWorktreeRemovalChange(repoId: string): void {
    this.workspaceChanges.publishWorktreeRemovalChange(repoId)
  }

  /** Unlike coarse repoId-only changes, lifecycle events name the workspace; removals resolve only id/path before teardown. */
  onWorktreeLifecycle(listener: (event: RuntimeWorktreeLifecycleEvent) => void): () => void {
    return this.worktreeLifecycleEvents.on(listener)
  }

  protected emitWorktreeLifecycle(event: RuntimeWorktreeLifecycleEvent): void {
    this.worktreeLifecycleEvents.emit(event)
  }

  // Host repo IPC bypasses runtime methods; invalidate paired clients without duplicating local repos:changed (#11994).
  notifyReposChangedForRemoteClients(): void {
    this.emitClientEvent({ type: 'reposChanged' })
  }

  // The PR coordinator is fed by desktop IPC, so its refreshes reach paired clients only through here.
  notifyPullRequestChangedForRemoteClients(change: PullRequestChange): void {
    this.emitClientEvent({ type: 'pullRequestChanged', ...change })
  }

  /** This host's MCP server list changed; its windows and every other client re-read it. */
  notifyMcpServersChanged(meta?: { displayOnly?: boolean }): void {
    if (!meta?.displayOnly) {
      noteMcpHostListChanged()
    }
    this.notifier?.mcpServersChanged?.()
    this.emitClientEvent({ type: 'mcpServersChanged' })
  }

  /** Non-throwing store read for fallback RPC paths that must degrade to null when store-less. */
  peekStore(): RuntimeStore | null {
    return this.store
  }

  /** What mobileRelay.hosts.list answers changed. */
  notifyRelayHostsChanged(): void {
    this.emitClientEvent({ type: 'relayHostsChanged' })
  }

  /** A relayed server's agent rows changed. */
  notifyRelayHostRowsChanged(hostId: `runtime:${string}`): void {
    this.emitClientEvent({ type: 'relayHostRowsChanged', hostId })
  }
}
