import { getRuntimeDesktopSurface } from '../construction/runtime-desktop-surface'
import type { OrcaRuntimeWithResolveBrowserNetworkExecutionHostForWorktree as TerminalWorkspaceScope } from '../terminal/launch/terminal-workspace-scope'
import { OrcaRuntimeWithSessionGraphReload } from './session-graph-reload-lifecycle'
import { HEADLESS_RUNTIME_WINDOW_ID } from '../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { startedMainTerminalSurfaces } from '../terminal/surface/main-terminal-surfaces'
import { windowStatusReplicaPool } from './window-status-replica-pool'
import type { FolderWorkspace } from '../../../shared/folder-workspaces/folder-workspace-types'
import type { ResolvedWorktree } from '../workspaces/catalog/runtime-worktree-path-identity'
import { RuntimeWorkspaceSelection } from '../workspaces/runtime-workspace-selection'
import { BrowserRpcRouting } from '../browser/client-pages/browser-rpc-routing'
import { getRuntimeBrowserPageRegistry } from '../browser/client-pages/runtime-browser-page-registry'
import {
  ownsBrowserTabBarWorkspace,
  resolveBrowserHostWorkspaceSelector
} from '../browser/tabs/browser-host-workspaces'
import { readBrowserTabBar } from '../browser/tabs/browser-tab-listing'
import { HostedPageListDelivery } from '../session-tabs/publication/hosted-page-list-delivery'

export abstract class OrcaRuntimeWithTransitionGraphReloadToTerminalState extends OrcaRuntimeWithSessionGraphReload {
  protected readonly workspaceSelection = new RuntimeWorkspaceSelection({
    getStore: () => this.store,
    resolveCandidate: (...args) => this.workspaceSelectors.resolveWorkspace(...args),
    folderToWorktree: (folder) => this.folderWorkspaceToResolvedWorktree(folder),
    floatingToWorktree: (path) => this.floatingWorkspaceToResolvedWorktree(path)
  })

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
    resolveWorkspace: (selector) => this.resolveBrowserWorkspace(selector),
    resolveExecutionHost: (worktree) =>
      this.resolveBrowserNetworkExecutionHostForWorktree(worktree),
    showsPagesHere: () => this.hasAuthoritativeWindow() || Boolean(this.offscreenBrowserBackend)
  })

  readonly hostedPageLists = new HostedPageListDelivery({
    reconciliation: this.clientHostedPageReconciliation,
    selectListeners: (...args) => this.selectMobileSessionTabsListeners(...args),
    listOf: (deviceId, worktree) => this.sessionTabListOwners.listNameOf(deviceId, worktree),
    createDelivery: (list) => this.createMobileSessionTabsDelivery(list),
    readTabs: (...args) => this.getMobileSessionTabsForWorktree(...args),
    nextSequence: () => ++this.mobileSessionTabsChangeSequence
  })

  protected resolveWorkspaceSelector(
    ...args: Parameters<RuntimeWorkspaceSelection['resolve']>
  ): Promise<ResolvedWorktree> {
    return this.workspaceSelection.resolve(...args)
  }

  protected resolveBrowserWorkspace(selector: string): Promise<ResolvedWorktree> {
    return this.workspaceSelection.resolveForBrowser(selector)
  }

  getAuthoritativeWindowId(missingWindowMessage = 'No renderer window available'): number {
    const windowId = this.getAvailableAuthoritativeWindowId()
    if (windowId === null) {
      throw new Error(missingWindowMessage)
    }
    return windowId
  }

  protected getAvailableAuthoritativeWindowId(): number | null {
    const surface = getRuntimeDesktopSurface()
    const windowId = this.authoritativeWindowId
    if (windowId !== null && surface.hasWindow(windowId)) {
      return windowId
    }
    for (const candidateId of this.windowPublishers.entries.keys()) {
      if (candidateId !== HEADLESS_RUNTIME_WINDOW_ID && surface.hasWindow(candidateId)) {
        return candidateId
      }
    }
    return null
  }

  protected hasAuthoritativeWindow(): boolean {
    return this.getAvailableAuthoritativeWindowId() !== null
  }

  isAuthoritativeWindowLive(windowId: number | null): boolean {
    const liveWindowId = this.getAvailableAuthoritativeWindowId()
    if (liveWindowId === null || liveWindowId === HEADLESS_RUNTIME_WINDOW_ID) {
      return false
    }
    return windowId === null || liveWindowId === windowId
  }

  protected abstract floatingWorkspaceToResolvedWorktree(path: string): ResolvedWorktree
  protected abstract folderWorkspaceToResolvedWorktree(folder: FolderWorkspace): ResolvedWorktree

  protected abstract resolveBrowserNetworkExecutionHostForWorktree(
    ...args: Parameters<TerminalWorkspaceScope['resolveBrowserNetworkExecutionHostForWorktree']>
  ): ReturnType<TerminalWorkspaceScope['resolveBrowserNetworkExecutionHostForWorktree']>

  private clearRendererTerminalGraphState(): void {
    this.terminalIdentity.clearTabs()
    this.terminalIdentity.clearLeaves()
    this.leavesByPtyId.clear()
    this.terminalIdentity.clearHandles()
    this.terminalIdentity.clearLeafBindings()
    this.terminalHandleRetirement.clearIncarnations()
    this.terminalWaiters.rejectRendererBound('terminal_handle_stale')
    this.refreshWritableFlags()
  }

  protected transitionGraphReloadToTerminalState(windowId: number): void {
    if (this.shouldRestoreHeadlessGraph(windowId)) {
      this.restoreHeadlessGraphAuthority()
      return
    }
    this.graphStatus = 'unavailable'
    this.terminalSideEffects.setConsumerAvailable(false)
    this.rememberDetachedPreAllocatedLeaves()
    this.clearRendererTerminalGraphState()
    this.releaseUnseededPhoneFrames()
    this.releaseAgentSenderHistoryIfUnobserved()
  }

  protected shouldRestoreHeadlessGraph(windowId: number): boolean {
    return (
      !this.isFrozenForQuit() &&
      windowId !== HEADLESS_RUNTIME_WINDOW_ID &&
      this.headlessGraphFallbackAvailable
    )
  }

  protected restoreHeadlessGraphAuthority(): void {
    this.terminalIdentity.advanceRendererEpoch()
    this.windowPublishers.clearForHeadless()
    this.authoritativeWindowId = HEADLESS_RUNTIME_WINDOW_ID
    this.graphStatus = 'ready'
    this.rendererGeneration = null
    this.terminalSideEffects.setConsumerAvailable(false)
    this.clearRendererTerminalGraphState()
    this.sessionTabsInventoryPublication.markPublished()
    this.releaseUnseededPhoneFrames()
    windowStatusReplicaPool(this).clear()
    this.releaseAgentSenderHistoryIfUnobserved()

    this.headlessGraphFallbackAvailable = true
    const surfaces = startedMainTerminalSurfaces(this)
    surfaces?.clearWindowContributions()
    // The window's view no longer leads: every workspace falls back to clients or the saved view.
    surfaces?.refreshOwnedRows()
    surfaces?.republish({ force: true })
  }

  /** A reloading graph keeps main-created tabs; only an unavailable one cannot hold a run terminal. */
  canOpenRunTerminals(): boolean {
    return this.graphStatus !== 'unavailable'
  }

  assertGraphReady(): void {
    if (this.graphStatus !== 'ready') {
      throw new Error('runtime_unavailable')
    }
  }

  protected captureReadyGraphEpoch(): number {
    this.assertGraphReady()
    return this.rendererGraphEpoch
  }

  protected assertStableReadyGraph(expectedGraphEpoch: number): void {
    if (this.graphStatus !== 'ready' || this.rendererGraphEpoch !== expectedGraphEpoch) {
      throw new Error('runtime_unavailable')
    }
  }

  /** Null when no window is attached: there is no renderer to fence. A booting or reloading one throws. */
  protected captureRendererGraphFence(): number | null {
    return this.authoritativeWindowId === null ? null : this.captureReadyGraphEpoch()
  }

  protected assertRendererGraphFence(fence: number | null): void {
    if (fence !== null) {
      this.assertStableReadyGraph(fence)
    } else if (this.authoritativeWindowId !== null) {
      // A window attached mid-operation; its renderer owns the graph again.
      throw new Error('runtime_unavailable')
    }
  }
}
