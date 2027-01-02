import type { BrowserSessionProfileChange } from '#shared/browser/workspaces/browser-workspace-types'
import { randomUUID } from 'node:crypto'
import type {
  ClientHostedBrowserRow,
  ClientHostedBrowserRowsEvent
} from '#shared/browser/client-hosting/client-hosted-browser-rows'
import type { AgentBrowserBridge } from '../../browser/agent-browser/agent-browser-bridge'
import type { BrowserBackend } from '../../browser/browser-backend'
import type { BrowserTabLiveRowFields } from '../../browser/guest-lifecycle/manager/browser-tab-live-row-fields'
import type { ServerPagePopupPresentation } from '../../browser/guest-lifecycle/popups/browser-popup-ownership'
import type { EmulatorBridge } from '../../emulator/emulator-bridge'
import type { BrowserHostLeaseRegistry } from '../browser-host/leases/browser-host-lease-registry'
import { createBrowserHostLeases } from '../browser-host/leases/create-browser-host-leases'
import type { WindowRelayLists } from '../client/events/window-relay-guard'
import type {
  RuntimeEdgeCommandController,
  RuntimeEdgeCommandSurface
} from '../construction/runtime-edge-command-controller'
import { RuntimeEmulatorBinding } from '../emulator/runtime-emulator-binding'
import type { MobileBrowserTabClose } from '../session-lifecycle/close/mobile-browser-tab-close'
import type { SavedBrowserTabClose } from '../session-lifecycle/close/saved-browser-tab-close'
import type { HeadlessBrowserTabRows } from '../session-lifecycle/projection/headless-browser-tab-rows'
import type { HeadlessBrowserTabReconciliation } from '../session-lifecycle/projection/reconcile-headless-mobile-session-browser-tabs'
import type { BrowserRowRetirement } from '../session-tabs/layout/browser-row-retirement'
import { holderOfTabList, windowOwns } from '../session-tabs/person/person-workspace-target'
import { HeldPageStarts } from '../session-tabs/person/teammate-workspace-surfaces'
import type { MobileBrowserTabOwnership } from '../session-tabs/restoration/mobile-browser-tab-ownership'
import { emptyMobileSessionTabsSnapshot } from '../session-tabs/publication/empty-session-tabs-frame'
import { resolveBrowserTargetOwnerWindowKey } from '../window-ownership/browser-target-window-owner'
import { AgentOwnTabs } from './agent-tabs/agent-own-tabs'
import { createBrowserCommandControls } from './browser-command-controls'
import { createBrowserRowControls } from './browser-row-controls'
import type { BrowserRpcRouting } from './client-pages/browser-rpc-routing'
import type { ClientHostedBrowserPageSaves } from './client-pages/client-hosted-browser-page-saves'
import type { ClientHostedBrowserRowPublisher } from './client-pages/client-hosted-browser-row-publication'
import type { ClientPageList } from './client-pages/runtime-browser-client-page'
import { getRuntimeBrowserPageRegistry } from './client-pages/runtime-browser-page-registry'
import type { BrowserOwnerWindowTarget } from './commands/browser-command-contracts'
import type { RuntimeBrowserDriverController } from './driver/runtime-browser-driver-controller'
import { createServeBrowserTabs } from './headless/create-serve-browser-tabs'
import type { ServeBrowserPageState } from './headless/serve-browser-tab-layout'
import type { ServeBrowserTabs } from './headless/serve-browser-tabs'
import { runtimeBrowserEngineSessionTabs } from './installation/runtime-browser-commands-factory'
import { RuntimeBrowserHostBindings } from './installation/runtime-browser-host-bindings'
import { PendingBrowserMetadata } from './pending-browser-metadata'
import { forgetEndedTerminalOutputs } from '../terminal/output/tail/ended-terminal-output'
import { releaseRemovedWorkspacePages } from './release-removed-workspace-pages'
import { collectRuntimeBrowserPageIds } from './runtime-browser-page-ids'
import type { RuntimeBrowser, RuntimeBrowserDeps } from './runtime-browser-contract'

const NO_LIVE_PAGE: BrowserTabLiveRowFields = { certificateFailure: null }

export class RuntimeBrowserPart implements RuntimeBrowser {
  readonly heldPageStarts = new HeldPageStarts()
  readonly agentOwnTabs = new AgentOwnTabs()
  readonly browserHostBindings = new RuntimeBrowserHostBindings()
  readonly hostLeases: BrowserHostLeaseRegistry
  readonly serveBrowserTabs: ServeBrowserTabs
  readonly edgeCommands: RuntimeEdgeCommandController
  /** For the driver commands the service installs. */
  readonly browserDrivers: RuntimeBrowserDriverController
  readonly browserRpcRouting: BrowserRpcRouting
  readonly mobileBrowserTabs: MobileBrowserTabOwnership
  readonly headlessBrowserTabRows: HeadlessBrowserTabRows
  readonly headlessBrowserTabs: HeadlessBrowserTabReconciliation
  readonly clientHostedBrowserRows: ClientHostedBrowserRowPublisher
  readonly clientBrowserPageSaves: ClientHostedBrowserPageSaves
  readonly savedBrowserTabClose: SavedBrowserTabClose
  readonly mobileBrowserTabClose: MobileBrowserTabClose
  readBrowserTabLiveRow: RuntimeBrowser['readBrowserTabLiveRow'] = () => NO_LIVE_PAGE

  private readonly emulatorBinding = new RuntimeEmulatorBinding()
  private readonly browserRowRetirement: BrowserRowRetirement

  private readonly pendingMetadata = new PendingBrowserMetadata((list) =>
    this.deps.tabs().notifyMobileSessionTabsChanged(list, 'metadata')
  )

  constructor(private readonly deps: RuntimeBrowserDeps) {
    this.hostLeases = createBrowserHostLeases(deps.host, (page) => this.notifyBrowserPageList(page))
    this.serveBrowserTabs = createServeBrowserTabs(deps, this.browserHostBindings)
    const commands = createBrowserCommandControls(deps, {
      browserHostBindings: this.browserHostBindings,
      emulatorBinding: this.emulatorBinding,
      hostLeases: this.hostLeases,
      serveBrowserTabs: this.serveBrowserTabs,
      notifyBrowserPageList: (page) => this.notifyBrowserPageList(page),
      ownerWindowKeyForBrowserTarget: (target) => this.ownerWindowKeyForBrowserTarget(target),
      ownerWindowKeyForWorkspaceKey: (key) => this.ownerWindowKeyForWorkspaceKey(key),
      retireRuntimeOwnedBrowserSessionTab: (...row) =>
        this.retireRuntimeOwnedBrowserSessionTab(...row)
    })
    this.edgeCommands = commands.edgeCommands
    this.browserDrivers = commands.browserDrivers
    this.browserRpcRouting = commands.browserRpcRouting

    const rows = createBrowserRowControls(deps, {
      getRowBridge: () => this.agentBrowserBridge,
      browserHostBindings: this.browserHostBindings,
      hostLeases: this.hostLeases,
      serveBrowserTabs: this.serveBrowserTabs,
      browserTabClose: (params) => this.browserTabClose(params),
      hasPendingMetadata: (list) => this.pendingMetadata.has(list),
      cancelBrowserMetadataChanges: (list) => this.cancelBrowserMetadataChanges(list)
    })
    this.mobileBrowserTabs = rows.mobileBrowserTabs
    this.headlessBrowserTabRows = rows.headlessBrowserTabRows
    this.headlessBrowserTabs = rows.headlessBrowserTabs
    this.clientHostedBrowserRows = rows.clientHostedBrowserRows
    this.clientBrowserPageSaves = rows.clientBrowserPageSaves
    this.browserRowRetirement = rows.browserRowRetirement
    this.savedBrowserTabClose = rows.savedBrowserTabClose
    this.mobileBrowserTabClose = rows.mobileBrowserTabClose
  }

  private desktopRows: RuntimeBrowser['agentBrowserBridge'] = null

  get agentBrowserBridge(): RuntimeBrowser['agentBrowserBridge'] {
    return this.browserHostBindings.agentBridge ?? this.desktopRows
  }

  get offscreenBrowserBackend(): BrowserBackend | null {
    return this.browserHostBindings.offscreenBackend
  }

  getAgentBrowserBridge(): AgentBrowserBridge | null {
    return this.browserHostBindings.agentBridge
  }

  setAgentBrowserBridge(bridge: AgentBrowserBridge | null): void {
    this.browserHostBindings.setAgentBridge(bridge)
  }

  setAgentBrowserBridgeLoader(loader: (() => Promise<AgentBrowserBridge>) | null): void {
    this.browserHostBindings.setAgentBridgeLoader(loader)
  }

  ensureAgentBrowserBridge(): Promise<AgentBrowserBridge | null> {
    return this.browserHostBindings.ensureAgentBridge()
  }

  getOffscreenBrowserBackend(): BrowserBackend | null {
    return this.browserHostBindings.offscreenBackend
  }

  setOffscreenBrowserBackend(backend: BrowserBackend | null): void {
    this.browserHostBindings.offscreenBackend = backend
  }

  getEmulatorBridge(): EmulatorBridge | null {
    return this.emulatorBinding.get()
  }

  setEmulatorBridge(bridge: EmulatorBridge | null): void {
    this.emulatorBinding.set(bridge)
  }

  setEmulatorBridgeLoader(loader: () => Promise<EmulatorBridge>): void {
    this.emulatorBinding.setLoader(loader)
  }

  ensureEmulatorBridge(): Promise<EmulatorBridge | null> {
    return this.emulatorBinding.ensure()
  }

  emulatorPortsWatchedBy(device: string): ReadonlySet<number> {
    return this.edgeCommands.emulatorPortsWatchedBy(device)
  }

  getBrowserRemoteViewerPages(): string[] {
    return this.edgeCommands.getBrowserRemoteViewerPages()
  }

  // Why: browser profiles change in main's session registry, outside runtime methods.
  notifyBrowserProfilesChanged(change?: BrowserSessionProfileChange): void {
    this.deps.window.notifier?.browserProfilesChanged()
    this.notifyBrowserProfileClients(change)
  }

  notifyBrowserProfileClients(change?: BrowserSessionProfileChange): void {
    this.deps.events.emitClientEvent({ type: 'browserProfilesChanged', ...change })
  }

  browserTabCreate(
    ...args: Parameters<RuntimeEdgeCommandSurface['browserTabCreate']>
  ): ReturnType<RuntimeEdgeCommandSurface['browserTabCreate']> {
    return this.edgeCommands.surface.browserTabCreate(...args)
  }

  browserTabClose(
    ...args: Parameters<RuntimeEdgeCommandSurface['browserTabClose']>
  ): ReturnType<RuntimeEdgeCommandSurface['browserTabClose']> {
    return this.edgeCommands.surface.browserTabClose(...args)
  }

  /** A teammate's browser tab create, filed into their own list `list` (resolved once at admission,
   *  `CallerTabLists.browserListOf`): stamped as its page is published, so no host list ever shows it. */
  async createOwnListBrowserTab(
    params: Parameters<RuntimeEdgeCommandSurface['browserTabCreate']>[0],
    caller: Parameters<RuntimeEdgeCommandSurface['browserTabCreate']>[1],
    list: string
  ): Promise<{ browserPageId: string }> {
    const { home, holder: listHolder } = holderOfTabList(list)
    if (!listHolder) {
      throw new Error('teammate_tab_list_required')
    }
    const browserPageId = params.page ?? randomUUID()
    const created = await this.heldPageStarts.whileStarting(browserPageId, listHolder, () =>
      this.browserTabCreate({ ...params, worktree: `id:${home}`, page: browserPageId }, caller)
    )
    if (params.activate !== false) {
      // Their device shows what it opened; no other list's pick moves.
      await this.deps.tabEdits().activateMobileSessionTab(`id:${home}`, browserPageId, undefined, {
        person: listHolder,
        navigation: 'caller',
        clientNavigationId: caller?.pairedDeviceId,
        notifyClients: true
      })
    }
    return created
  }

  /** Moves only the paired client whose click opened a server page's popup, as with a link it opens. */
  async showServerPagePopupToClient(popup: ServerPagePopupPresentation): Promise<void> {
    await this.deps
      .tabEdits()
      .createdBrowserTabSelection.select(popup.worktreeId, popup.browserPageId, {
        focusesHost: false,
        caller: { clientNavigationId: popup.pairedDeviceId, navigation: 'caller', follows: true }
      })
  }

  /** Also prunes the row of a page a lost browser host took with it. */
  retireRuntimeOwnedBrowserSessionTab(...row: Parameters<BrowserRowRetirement['retire']>): boolean {
    return this.browserRowRetirement.retire(...row)
  }

  releaseRemovedWorktreeHostSessions(
    worktreeId: string,
    entryPoint: 'worktree-removal' | 'folder-removal' | 'project-removal'
  ): void {
    this.deps.workspaceCreation().forgetWorktreeCreate(worktreeId)
    forgetEndedTerminalOutputs(this.deps.records.ptysById, worktreeId)
    releaseRemovedWorkspacePages(this.deps.host.key, this, worktreeId, entryPoint)
  }

  /** The one way a browser page's change is announced, from every page write and client-page path:
   *  only the list that holds the page (its workspace) hears, and saves it. */
  notifyBrowserPageList(page: ClientPageList, change?: 'metadata'): void {
    if (change === 'metadata' && this.pendingMetadata.schedule(page.workspaceId)) {
      return
    }
    this.deps.tabs().notifyMobileSessionTabsChanged(page.workspaceId, change)
  }

  flushBrowserMetadataChanges(): void {
    this.pendingMetadata.close()
  }

  publishPendingBrowserMetadata(list: string): void {
    this.pendingMetadata.flush(list)
  }

  cancelBrowserMetadataChanges(list: string): void {
    this.pendingMetadata.cancel(list)
  }

  clearPendingBrowserMetadata(): void {
    this.pendingMetadata.clear()
  }

  serveBrowserPageNavigated(page: ServeBrowserPageState): void {
    // A phone drawing the tab itself gets no screencast; the tab list is how it learns the page's address.
    if (this.serveBrowserTabs.navigated(page)) {
      this.deps.tabs().notifyMobileSessionTabsChanged(page.worktreeId)
    }
  }

  /** A window page's live row fields changed: main's rows of its workspace take them. */
  windowBrowserPageChanged(worktreeId: string): void {
    if (this.deps.tabs().mainWritesSessionRows(worktreeId)) {
      this.deps.tabs().refreshMainOwnedRows([worktreeId])
    }
  }

  /** The browser host's reader of a tab's live row fields (its pages' guests). */
  setBrowserTabLiveRowReader(
    reader: RuntimeBrowser['readBrowserTabLiveRow'],
    desktopRows: RuntimeBrowser['agentBrowserBridge'] = null
  ): void {
    this.desktopRows = desktopRows
    this.readBrowserTabLiveRow = reader
  }

  /** A main-written workspace's live browser pages (client-hosted, offscreen), which its layout
   *  never lists. A workspace main holds no rows for starts from none, so its only pages still show. */
  refreshRuntimeBrowserPages(worktreeId: string): boolean {
    const instanceId = this.deps.host.store?.getWorktreeMeta(worktreeId)?.instanceId
    const tabs = this.deps.tabs()
    const stored =
      tabs.mobileSessionTabsByWorktree.get(worktreeId) ??
      emptyMobileSessionTabsSnapshot(worktreeId, instanceId, tabs.mainRowsEpoch(undefined))
    this.headlessBrowserTabs.reconcile(worktreeId, stored)
    return true
  }

  runtimeBrowserPageIds(worktreeId: string): ReadonlySet<string> {
    const backend = this.offscreenBrowserBackend
    return collectRuntimeBrowserPageIds({
      worktreeId,
      registryPages: getRuntimeBrowserPageRegistry(this.deps.host.key).pagesOf(worktreeId),
      backend,
      bridge: this.agentBrowserBridge,
      unstartedServeTabs: backend ? this.serveBrowserTabs.listUnstarted(worktreeId) : [],
      engineSessionTabs: backend ? undefined : runtimeBrowserEngineSessionTabs(worktreeId)
    })
  }

  /** Startup calls this before attach, so runtime construction stays free of persistence reads. */
  rehydrateClientHostedBrowserPages(): void {
    this.clientBrowserPageSaves.rehydrate()
  }

  /** Host rows follow which computers are the owner's: re-read once pairing loads or devices change. */
  republishClientHostedBrowserRows(): void {
    this.clientHostedBrowserRows.publishAll()
  }

  /** Serves a hydrating host renderer; the publisher counts this as a delivery, not a read. */
  readonly listClientHostedBrowserRows = (): ClientHostedBrowserRowsEvent[] =>
    this.clientHostedBrowserRows.deliverHydrationSnapshot()

  /** The row this server's window shows for a client-placed page; phones name its desktop from it. */
  readonly describeClientHostedBrowserPage = (
    browserPageId: string
  ): ClientHostedBrowserRow | undefined => this.clientHostedBrowserRows.row(browserPageId)

  windowRelayLists(): WindowRelayLists {
    return {
      heldPty: (ptyId) => this.deps.records.isTeammatePtyId(ptyId),
      heldPage: (browserPageId) => {
        const registry = getRuntimeBrowserPageRegistry(this.deps.host.key)
        const page = registry.getPage(browserPageId)
        // Filed under a teammate's own workspace, or theirs while it starts.
        return page ? !windowOwns(page.workspaceId) : registry.heldBy(browserPageId) !== null
      }
    }
  }

  ownerWindowKeyForWorkspaceKey(workspaceKey: string): string {
    return this.deps.window.windowOwnership.ownerOf(
      this.deps.catalog.resolveWorkspaceIdentity(workspaceKey)
    )
  }

  readonly ownerWindowKeyForBrowserTarget = (target: BrowserOwnerWindowTarget): string | null =>
    resolveBrowserTargetOwnerWindowKey(this.deps.host.service, target, this.deps.host.store)
}
