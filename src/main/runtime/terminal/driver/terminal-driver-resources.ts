import type { StructuredAgentSessionHostRequest as ChatHostRequest } from '../../agent-session/installation/structured-agent-session-runtime'
import type { RuntimeServiceCommandSurface } from '../../construction/runtime-service-command-surface'
import type { WorkspaceSessionPartitionId } from '../../../../shared/workspace-session/teammate-homes-session-partition'
import type { OrcaRuntimeWithCloseStructuredAgentSessionTab as ChatPresentation } from '../../session-tabs/chat/structured-session-tab-close'
import type { ResolvedWorktree } from '../../workspaces/catalog/runtime-worktree-path-identity'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import type { RuntimeAccountController } from '../../agent-session/environment/runtime-account-controller'
import type { BrowserNetworkExecutionHost } from '../../../../shared/browser/client-hosting/browser-network-execution-host'
import type { BrowserSessionTabSelectionOptions } from '../../browser/tabs/browser-tab-create-publication'
import type { BrowserOwnerWindowTarget } from '../../browser/commands/browser-command-contracts'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { PtyLivenessVerdict } from '../../../../shared/terminal/pty/lifecycle/pty-liveness-verdict'
import type {
  RuntimeTerminalClose,
  RuntimeTerminalRead
} from '../../../../shared/terminal/runtime/runtime-terminal-contracts'
import type { ExactWorkerProviderSession } from '../../../../shared/orchestration/workers/orchestration-worker-output'
import type { RuntimeProviderSnapshotReadOptions } from '../output/provider-snapshot-read-options'
import { OrcaRuntimeWithFitOverrideListeners } from '../lifecycle/terminal-view-resources'
import {
  HEADLESS_RUNTIME_WINDOW_ID,
  type RuntimeTerminalDriverState
} from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type {
  ApplyLayoutResult,
  LayoutQueueEntry,
  PendingSoftLeaverEntry,
  PtyLayoutState,
  PtyLayoutTarget,
  TerminalResizeEvent
} from '../layout/terminal-layout-state'

import { RuntimeTerminalDriverController } from './runtime-terminal-driver-controller'
import { RuntimeEdgeCommandController } from '../../construction/runtime-edge-command-controller'
import { getBrowserHostLeaseRegistry } from '../../browser-host/leases/browser-host-lease-registry-instance'
import { getRuntimeBrowserPageRegistry } from '../../browser/client-pages/runtime-browser-page-registry'
import { isSharedBotWorkspace } from '../../browser/client-pages/server-agent-tab-placement'
import { getBrowserHostRequestRegistry } from '../../browser-host/leases/browser-host-request-registry'

import { RuntimeBrowserDriverController } from '../../browser/driver/runtime-browser-driver-controller'
import { RemoteDesktopTerminalFloor } from '../layout/remote-desktop-terminal-floor'
import type { StatsCollector } from '../../../stats/collector'
import { RuntimeRemoteFetchController } from '../../repositories/runtime-remote-fetch-controller'
import { RuntimeWorktreeBaseReconciliation } from '../../workspaces/metadata/runtime-worktree-base-reconciliation'
import { RuntimeWorktreeRemovalInFlight } from '../../workspaces/removal/runtime-worktree-removal-in-flight'
import { ServeBrowserTabs } from '../../browser/headless/serve-browser-tabs'
import { readBrowserTabBar } from '../../browser/tabs/browser-tab-listing'
import { resolveRemoteCliBrowserScopeSelector } from '../../desktop-browser-bridge/remote-cli-browser-scope'
import { peekDesktopBrowserBridgeRegistry } from '../../desktop-browser-bridge/desktop-browser-bridge-registry'
import {
  ownsBrowserTabBarWorkspace,
  resolveBrowserHostWorkspaceSelector
} from '../../browser/tabs/browser-host-workspaces'
import { readSavedBrowserPageAnnotations } from '../../browser/tabs/browser-tab-annotations'
import type { ServeBrowserPageState } from '../../browser/headless/serve-browser-tab-layout'
import type { LayoutCommand } from '../../../../shared/workspace-layout/workspace-layout-command-types'
import type { EmulatorBridge } from '../../../emulator/emulator-bridge'
import { createRuntimeEmulatorCommandHost } from '../../emulator/runtime-emulator-command-host'

export abstract class OrcaRuntimeWithTerminalDrivers extends OrcaRuntimeWithFitOverrideListeners {
  abstract ensureEmulatorBridge(): Promise<EmulatorBridge | null>
  abstract currentLocalStructuredSessionPresentation(
    ...args: Parameters<ChatPresentation['currentLocalStructuredSessionPresentation']>
  ): ReturnType<ChatPresentation['currentLocalStructuredSessionPresentation']>

  abstract captureStructuredAgentSessionPresentation(
    ...args: Parameters<ChatPresentation['captureStructuredAgentSessionPresentation']>
  ): ReturnType<ChatPresentation['captureStructuredAgentSessionPresentation']>

  abstract removeCapturedStructuredSessionSavedTabs(
    ...args: Parameters<ChatPresentation['removeCapturedStructuredSessionSavedTabs']>
  ): ReturnType<ChatPresentation['removeCapturedStructuredSessionSavedTabs']>

  declare registerSubscriptionCleanup: RuntimeServiceCommandSurface['registerSubscriptionCleanup']
  declare cleanupSubscription: RuntimeServiceCommandSurface['cleanupSubscription']

  protected abstract resolveBrowserWorkspace(selector: string): Promise<ResolvedWorktree>
  protected abstract resolveBrowserNetworkExecutionHostForWorktree(worktree?: {
    id: string
    repoId?: string
    hostId?: WorkspaceSessionPartitionId
  }): BrowserNetworkExecutionHost | Promise<BrowserNetworkExecutionHost>
  abstract getAuthoritativeWindowId(missingWindowMessage?: string): number
  protected abstract getAvailableAuthoritativeWindowId(): number | null
  protected abstract hasAuthoritativeWindow(): boolean
  protected abstract markHeadlessBrowserSessionTabActive(
    worktreeId: string | undefined,
    browserPageId: string,
    options: BrowserSessionTabSelectionOptions
  ): Promise<void>
  abstract notifyMobileSessionTabsChanged(worktreeId?: string): void
  protected abstract getWorkspaceSessionHostIdForWorktree(
    worktreeId: string
  ): WorkspaceSessionPartitionId
  protected abstract setWorkspaceSessionForWorktree(
    worktreeId: string,
    session: WorkspaceSessionState
  ): void
  declare protected readonly accounts: RuntimeAccountController
  declare protected readonly getPairedDeviceNameFn: (pairedDeviceId: string) => string | null
  abstract retireRuntimeOwnedBrowserSessionTab(
    worktreeId: string,
    browserPageId: string,
    options?: { skipSavedClose?: boolean }
  ): boolean
  protected abstract resolveEmulatorWorkspaceId(selector: string): Promise<string>
  protected abstract resolveEmulatorCleanupWorkspaceId(selector: string): Promise<string>
  ownerWindowKeyForWorkspaceKey(_workspaceKey: string): string | null {
    return null
  }
  ownerWindowKeyForBrowserTarget(_target: BrowserOwnerWindowTarget): string | null {
    return null
  }
  abstract requireStore(): RuntimeStore
  abstract getRuntimeId(): string
  abstract hasRawTerminalViewSubscriber(ptyId: string): boolean
  abstract resolveTerminalHandleByProcessIncarnation(
    processIncarnation: string,
    serializedHostScope: string | null
  ): string | null
  abstract getTerminalLivenessVerdict(handle: string): PtyLivenessVerdict | null
  abstract checkTerminalAgentPresence(
    handle: string,
    exitedSince: number
  ): Promise<'live' | 'unverifiable' | 'exited' | null>
  abstract ensureStructuredAgentSessionHost(request?: ChatHostRequest): Promise<void>
  abstract inspectTerminalProcessIncarnationLiveness(
    processIncarnation: string,
    serializedHostScope: string | null
  ): Promise<'live' | 'exited' | 'unverifiable'>
  abstract closeTerminal(handle: string): Promise<RuntimeTerminalClose>
  abstract getExactWorkerProviderSession(
    handle: string,
    observedAfter: number
  ): ExactWorkerProviderSession | null
  abstract readTerminal(
    handle: string,
    opts?: {
      cursor?: number
      limit?: number
      screen?: boolean
    },
    providerSnapshot?: RuntimeProviderSnapshotReadOptions
  ): Promise<RuntimeTerminalRead>

  abstract getDriver(ptyId: string): RuntimeTerminalDriverState
  protected abstract enqueueLayout(
    ptyId: string,
    target: PtyLayoutTarget
  ): Promise<ApplyLayoutResult>
  abstract mobileTookFloor(
    ptyId: string,
    clientId: string,
    previousFloor?: RuntimeTerminalDriverState,
    isCurrent?: () => boolean
  ): Promise<void>
  protected abstract resolveDesktopRestoreTarget(ptyId: string): { cols: number; rows: number }
  protected abstract savedPhoneFitBaseline(
    ptyId: string
  ): { cols: number; rows: number } | undefined
  abstract getTerminalSize(ptyId: string): { cols: number; rows: number } | null

  // Mobile ownership locks desktop input/resize in both renderer and main; clientId selects the active phone viewport (docs/mobile-presence-lock.md).
  protected readonly terminalDrivers = new RuntimeTerminalDriverController({
    notifyChanged: (ptyId, next) => this.notifyWindowOfTerminalDriver(ptyId, next),
    canClaimMobileFloor: (ptyId, clientId) => {
      const softLeaver = this.pendingSoftLeavers.get(ptyId)
      return this.mobileSubscribers.get(ptyId)?.has(clientId) || softLeaver?.clientId === clientId
    },
    commitMobileFloor: (ptyId, clientId, previousFloor, isCurrent) =>
      this.mobileTookFloor(ptyId, clientId, previousFloor, isCurrent)
  })

  readonly serveBrowserTabs = new ServeBrowserTabs({
    backend: () => (this.hasAuthoritativeWindow() ? null : this.offscreenBrowserBackend),
    windowless: () => !this.hasAuthoritativeWindow(),
    livePageIds: (worktreeId) =>
      new Set(
        (this.agentBrowserBridge?.tabList?.(worktreeId).tabs ?? []).map((tab) => tab.browserPageId)
      ),
    savedWorktreeIds: () =>
      (this.store?.getWorkspaceSessionHostIds?.() ?? []).flatMap((hostId) =>
        Object.keys(this.store?.getWorkspaceSession?.(hostId)?.browserTabsByWorktree ?? {})
      ),
    session: (worktreeId) => this.getWorkspaceSessionForWorktree(worktreeId),
    hostId: (worktreeId) => this.getWorkspaceSessionHostIdForWorktree(worktreeId),
    save: (worktreeId, session) => this.setWorkspaceSessionForWorktree(worktreeId, session),
    // A layout-owner build writes served tabs through `layout.apply`.
    applyLayout: async (command: LayoutCommand, hostId: WorkspaceSessionPartitionId) => {
      const store = this.requireStore()
      if (!store.applyLayoutCommand) {
        throw new Error('layout_store_unavailable')
      }
      return store.applyLayoutCommand(command, [hostId])
    }
  })

  serveBrowserPageNavigated(page: ServeBrowserPageState): void {
    this.serveBrowserTabs.navigated(page)
    // A phone drawing the tab itself gets no screencast; the tab list is how it learns the page's address.
    this.notifyMobileSessionTabsChanged(page.worktreeId)
  }

  abstract ensureAgentBrowserBridge(): Promise<typeof this.agentBrowserBridge>

  protected readonly edgeCommands = new RuntimeEdgeCommandController({
    jiraHost: {
      getSettings: () => this.requireStore().getSettings(),
      getAgentEnvironment: () => this.accounts.getCommitMessageAgentEnvironment()
    },
    browserHost: {
      getRuntimeId: () => this.getRuntimeId(),
      getAgentBrowserBridge: () => this.agentBrowserBridge,
      ensureAgentBrowserBridge: () => this.ensureAgentBrowserBridge(),
      resolveWorkspaceSelector: (selector) =>
        resolveBrowserHostWorkspaceSelector(
          selector,
          (s) => this.resolveWorkspaceSelector(s),
          this.mobileSessionTabsByWorktree
        ),
      // Creating tabs, unlike page commands, needs a workspace this runtime owns.
      resolveBrowserWorkspace: (selector) =>
        resolveRemoteCliBrowserScopeSelector(selector) ?? this.resolveBrowserWorkspace(selector),
      getBrowserHostLeaseRegistry: () => getBrowserHostLeaseRegistry(this),
      getBrowserHostRequestRegistry: () => getBrowserHostRequestRegistry(this),
      isSharedBrowserWorkspace: (readWorkspace) => isSharedBotWorkspace(this.store, readWorkspace),
      getPairedDeviceName: (pairedDeviceId) => this.getPairedDeviceNameFn(pairedDeviceId),
      getRuntimeBrowserPageRegistry: () => getRuntimeBrowserPageRegistry(this),
      getDesktopBrowserBridgeUnroutedReason: () =>
        peekDesktopBrowserBridgeRegistry(this)?.unroutedReason() ?? null,
      resolveBrowserNetworkExecutionHost: (worktree) =>
        this.resolveBrowserNetworkExecutionHostForWorktree(worktree),
      getAuthoritativeWindowId: () => this.getAuthoritativeWindowId(),
      getAvailableAuthoritativeWindowId: () => this.getAvailableAuthoritativeWindowId(),
      ownerWindowKeyForBrowserTarget: (target) => this.ownerWindowKeyForBrowserTarget(target),
      getOffscreenBrowserBackend: () => this.offscreenBrowserBackend,
      markHeadlessBrowserSessionTabActive: this.markHeadlessBrowserSessionTabActive.bind(this),
      notifyHeadlessBrowserSessionTabsChanged: (worktreeId) =>
        this.notifyMobileSessionTabsChanged(worktreeId),
      notifyBrowserPageList: (page) => this.notifyBrowserPageList(page),
      readBrowserPageAnnotations: (browserPageId) =>
        readSavedBrowserPageAnnotations(this.store, browserPageId),
      readBrowserTabBar: (worktreeId) =>
        readBrowserTabBar(this.mobileSessionTabsByWorktree, worktreeId, (id) =>
          ownsBrowserTabBarWorkspace(this.store, id)
        ),
      retireRuntimeOwnedBrowserSessionTab: (worktreeId, browserPageId) =>
        this.retireRuntimeOwnedBrowserSessionTab(worktreeId, browserPageId),
      serveBrowserTabs: this.serveBrowserTabs
    },
    screencast: {
      registerSubscriptionCleanup: (subscriptionId, cleanup, connectionId) =>
        this.registerSubscriptionCleanup(subscriptionId, cleanup, connectionId),
      cleanupSubscription: (subscriptionId) => this.cleanupSubscription(subscriptionId),
      getDriver: (browserPageId) => this.browserDrivers.get(browserPageId),
      setDriver: (browserPageId, next) => this.browserDrivers.set(browserPageId, next),
      notifyRemoteViewersChanged: (browserPageId, hasRemoteViewers) =>
        this.notifier?.browserRemoteViewersChanged?.(browserPageId, hasRemoteViewers)
    },
    getBrowserCommands: () => this.browserCommands,
    emulatorHost: createRuntimeEmulatorCommandHost({
      getEmulatorBridge: () => this.emulatorBridge,
      ensureEmulatorBridge: () => this.ensureEmulatorBridge(),
      resolveEmulatorWorkspaceId: (selector) => this.resolveEmulatorWorkspaceId(selector),
      resolveEmulatorCleanupWorkspaceId: (selector) =>
        this.resolveEmulatorCleanupWorkspaceId(selector),
      getAuthoritativeWindowId: () => this.getAuthoritativeWindowId(),
      ownerWindowKeyForWorkspace: (worktreeId) => this.ownerWindowKeyForWorkspaceKey(worktreeId),
      getNotifier: () => this.notifier,
      onConnectionClosed: (key, cleanup, connectionId) =>
        this.registerSubscriptionCleanup(key, cleanup, connectionId),
      getStore: () => this.requireStore()
    })
  })

  // Tests and diagnostics replace screencast startup; other edge methods stay pre-bound.
  protected browserCommands = this.edgeCommands.getBrowserCommands()

  protected readonly browserDrivers = new RuntimeBrowserDriverController({
    notifyChanged: (browserPageId, next) =>
      this.notifier?.browserDriverChanged?.(browserPageId, next),
    screencasts: this.edgeCommands
  })

  protected readonly remoteDesktopFloor = new RemoteDesktopTerminalFloor({
    isMobileDriven: (ptyId) => this.getDriver(ptyId).kind === 'mobile',
    // A preview can reconnect before the phone recreates its live override after host restart.
    isPhoneFitHeld: (ptyId) =>
      this.terminalFitOverrides.has(ptyId) || !!this.savedPhoneFitBaseline(ptyId),
    getTerminalSize: (ptyId) => this.getTerminalSize(ptyId) ?? null,
    resolveHostTarget: (ptyId) =>
      this.savedPhoneFitBaseline(ptyId) ?? this.resolveDesktopRestoreTarget(ptyId),
    hostShowsTerminal: (ptyId) =>
      this.authoritativeWindowId !== HEADLESS_RUNTIME_WINDOW_ID && this.isOwnerPtyId(ptyId),
    applyLayout: async (ptyId, target) => {
      this.freshSubscribeGuard.add(ptyId)
      try {
        return await this.enqueueLayout(ptyId, target)
      } finally {
        this.freshSubscribeGuard.delete(ptyId)
      }
    }
  })

  // Keep the leaving client snapshot by PTY for ~250ms so reconnects/older clients avoid banner flashes and capturing phone-fit restore baselines (docs/mobile-presence-lock.md).
  protected pendingSoftLeavers = new Map<string, PendingSoftLeaverEntry>()

  // Preserve actual renderer pane geometry; phone-fit resizes overwrite ptySizes and must not become desktop restore baselines.
  protected lastRendererSizes = new Map<string, { cols: number; rows: number }>()

  // Desktop-fit notifications remeasure all panes, sometimes at wrong full width; suppress renderer resizes for 200ms after the server sets correct sizes.
  protected resizeSuppressedUntil = 0

  // Delay restore 300ms to avoid tab-switch thrashing; key by PTY so one client leaving two terminals retains both timers.
  protected pendingRestoreTimers = new Map<
    string,
    { timer: ReturnType<typeof setTimeout>; clientId: string }
  >()

  // Inline resized events carry fresh scrollback and monotonic layout seq so mobile drops stale transitions (docs/mobile-terminal-layout-state-machine.md).
  protected resizeListeners = new Map<string, Set<(event: TerminalResizeEvent) => void>>()

  // applyLayout alone writes layout, fit overrides and PTY resize; triggers enter enqueueLayout (docs/mobile-terminal-layout-state-machine.md).
  protected layouts = new Map<string, PtyLayoutState>()

  // Serialize resize awaits to preserve seq order; coalesce only same-kind/same-owner viewport ticks, retaining mode/floor changes and other owners for fairness.
  protected layoutQueues = new Map<string, LayoutQueueEntry>()

  // The first subscribe creates the layout entry; bypass the missing-entry short circuit until that enqueue resolves.
  protected freshSubscribeGuard = new Set<string>()

  protected stats: StatsCollector | null = null

  // Why: create and drift probes must share one fetch/freshness owner.
  protected readonly remoteFetches = new RuntimeRemoteFetchController()

  protected readonly worktreeBaseReconciliation = new RuntimeWorktreeBaseReconciliation(
    this.remoteFetches,
    () => this.notifier
  )

  protected readonly removeManagedWorktreeInFlight = new RuntimeWorktreeRemovalInFlight()
}
