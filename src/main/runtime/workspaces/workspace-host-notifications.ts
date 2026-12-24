import type { OrcaRuntimeWithStoredMobileSnapshotHasStalePreservedTab as BrowserOwnership } from '../session-tabs/restoration/mobile-session-publication-preservation'
import { getRuntimeBrowserPageRegistry } from '../browser/client-pages/runtime-browser-page-registry'
import { getBrowserHostLeaseRegistry } from '../browser-host/leases/browser-host-lease-registry-instance'
import { buildRuntimeClientBrowserTabs } from '../session-lifecycle/projection/build-runtime-client-browser-tabs'
import { HeadlessBrowserTabRows } from '../session-lifecycle/projection/headless-browser-tab-rows'
import { HeadlessBrowserTabReconciliation } from '../session-lifecycle/projection/reconcile-headless-mobile-session-browser-tabs'
import { SshRelayRecovery } from './ssh-relay-recovery'
import type { OrcaRuntimeWithHydrateHeadlessMobileSessionTabsFromWorkspaceSession } from '../session-tabs/restoration/mobile-session-hydration'
import type { OrcaRuntimeWithBuildHeadlessMobileSessionBrowserTabs } from '../session-lifecycle/projection/build-headless-mobile-session-browser-tabs'
import type { OrcaRuntimeWithScheduleMobileSessionTabsChanged } from '../session-tabs/publication/session-tabs-change-publication'
import type { RuntimeWorkspaceRepoScanRefresh } from './catalog/workspace-repo-scan-refresh'
import type { SshConnectionState } from '../../../shared/remote-runtime/ssh/ssh-types'
import { getPublicSshState } from '../hosts/platform-probe/public-ssh-state'
import type { AgentBrowserBridge } from '../../browser/agent-browser/agent-browser-bridge'
import type { BrowserBackend } from '../../browser/browser-backend'
import type { EmulatorBridge } from '../../emulator/emulator-bridge'
import { RuntimeWorkspaceCatalogEvents } from './catalog/runtime-workspace-catalog-events'

export abstract class OrcaRuntimeWithNotifySshStateChanged extends RuntimeWorkspaceCatalogEvents {
  protected abstract hydrateHeadlessMobileSessionTabsFromWorkspaceSession(
    ...args: Parameters<
      OrcaRuntimeWithHydrateHeadlessMobileSessionTabsFromWorkspaceSession['hydrateHeadlessMobileSessionTabsFromWorkspaceSession']
    >
  ): ReturnType<
    OrcaRuntimeWithHydrateHeadlessMobileSessionTabsFromWorkspaceSession['hydrateHeadlessMobileSessionTabsFromWorkspaceSession']
  >

  protected abstract refreshMobileSessionPtyRecords(
    ...args: Parameters<
      OrcaRuntimeWithBuildHeadlessMobileSessionBrowserTabs['refreshMobileSessionPtyRecords']
    >
  ): ReturnType<
    OrcaRuntimeWithBuildHeadlessMobileSessionBrowserTabs['refreshMobileSessionPtyRecords']
  >

  protected abstract notifyMobileSessionTabsChangedNow(
    ...args: Parameters<
      OrcaRuntimeWithScheduleMobileSessionTabsChanged['notifyMobileSessionTabsChangedNow']
    >
  ): ReturnType<
    OrcaRuntimeWithScheduleMobileSessionTabsChanged['notifyMobileSessionTabsChangedNow']
  >

  protected abstract invalidateSshWorktreeScanCacheInternal(
    ...args: Parameters<RuntimeWorkspaceRepoScanRefresh['invalidateSshWorktreeScanCacheInternal']>
  ): ReturnType<RuntimeWorkspaceRepoScanRefresh['invalidateSshWorktreeScanCacheInternal']>

  protected abstract getRendererOwnedBrowserPageIds(
    ...args: Parameters<BrowserOwnership['getRendererOwnedBrowserPageIds']>
  ): ReturnType<BrowserOwnership['getRendererOwnedBrowserPageIds']>

  protected abstract getAcceptedRendererIdentityKeysForMobileSessionSnapshot(
    ...args: Parameters<BrowserOwnership['getAcceptedRendererIdentityKeysForMobileSessionSnapshot']>
  ): ReturnType<BrowserOwnership['getAcceptedRendererIdentityKeysForMobileSessionSnapshot']>

  protected abstract isRendererOwnedMobileBrowserTab(
    ...args: Parameters<BrowserOwnership['isRendererOwnedMobileBrowserTab']>
  ): ReturnType<BrowserOwnership['isRendererOwnedMobileBrowserTab']>

  protected abstract isHeadlessBuiltMobileSessionPublicationBase(publicationEpoch: string): boolean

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
    publishTabs: (worktreeId) =>
      this.notifyMobileSessionTabsChangedNow(worktreeId, ++this.mobileSessionTabsChangeSequence),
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
    getRendererOwnedPageIds: (worktreeId) => this.getRendererOwnedBrowserPageIds(worktreeId),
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
      isHeadlessBuiltPublication: (epoch) =>
        this.isHeadlessBuiltMobileSessionPublicationBase(epoch),
      getAcceptedRendererIdentityKeys: (snapshot) =>
        this.getAcceptedRendererIdentityKeysForMobileSessionSnapshot(snapshot),
      isRendererOwnedTab: (snapshot, tab) => this.isRendererOwnedMobileBrowserTab(snapshot, tab),
      storeSnapshot: (worktreeId, snapshot) => this.storeMobileSessionSnapshot(worktreeId, snapshot)
    }
  )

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
    this.invalidateSshWorktreeScanCacheInternal(targetId)
  }
}
