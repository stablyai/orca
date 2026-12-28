import type {
  RemovedMobileSessionWorktree,
  ScopedTitleAuthorityObserver
} from '../../construction/runtime-session-state-types'
import type { PersistedMobileClientTabSelections } from '#shared/orca-profiles/persisted-state-types'
import type { RuntimeMobileSessionTerminalTab } from '#shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import type { RuntimeMobileSessionTabsSnapshot } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import {
  homeTabListOf,
  type TabListRef,
  type TabPerson
} from '../../../bots/team-share/teammate-rules'
import { ClientHostedPageReconciliationWindow } from '../../browser/client-pages/client-hosted-page-reconciliation-window'
import { ClientSessionTabSelectionStore } from '../../client/navigation/client-session-tab-selection'
import { WorkspaceTabObservers, type WorkspaceTabsChangedListener } from './workspace-tab-observers'
import type { RendererStatusBatches } from '../../session-graph/renderer-status-batches'
import type { HostMobileTerminalTheme } from '../../session-lifecycle/projection/host-mobile-terminal-theme'
import { mobileTerminalTabPaneKey } from '../../session-lifecycle/projection/mobile-terminal-tab-pane-key'
import { editorOpenGroup } from '../layout/editor-open-group'
import type { CallerTabLists } from '../person/caller-tab-lists'
import { personTabListOf } from '../person/person-workspace-target'
import { wirePageHolders } from '../person/tab-list-client-wiring'
import { ClosedTabReopenStack } from '../reopen/closed-tab-reopen-stack'
import type { StatusTabListLookup } from '../restoration/status-tab-list-lookup'
import { installWindowTabLists } from '../restoration/window-tab-list-install'
import { HeldTabLists } from './held-tab-lists'
import type { HostedPageListDelivery } from './hosted-page-list-delivery'
import { listedBrowserTabsByPageId } from './listed-browser-tabs'
import type { MobileSessionSnapshotsByWorktree } from './mobile-session-snapshots-by-worktree'
import type { MobileSessionTabListeners } from './mobile-session-tab-listeners'
import type { SessionTabLists, SessionTabListsDeps } from './session-tab-lists-contract'
import { createTabListCollaborators, type TabListCollaborators } from './tab-list-collaborators'
import type { TabListTouch } from './tab-list-touches'

type Lists = SessionTabLists
type Method = (...args: never) => unknown
type ArgumentsOf<Name extends keyof Lists> = Parameters<Extract<Lists[Name], Method>>

/** The published tab list of each workspace: who writes it, who reads it, and who hears of a change. */
export class SessionTabListsPart implements Lists {
  readonly mobileSessionTabsByWorktree: Lists['mobileSessionTabsByWorktree']
  // Main touches advance stored versions; compare renderer resends against the last accepted renderer stamp.
  // Its occupant and inventory let a later frame name that inventory instead of resending every row.
  readonly acceptedWindowSnapshots: Lists['acceptedWindowSnapshots'] = new Map()
  readonly clientSessionTabSelections = new ClientSessionTabSelectionStore()
  // #7587: hidden renderer graph-sync can time out after a live PTY spawns.
  // In-flight mobile creates let the spawn publish main-side; ordinary renderer spawns must not.
  readonly pendingTerminalCreates: Lists['pendingTerminalCreates'] = new Map()
  readonly closedTabs = new ClosedTabReopenStack()

  readonly agentStatusHeartbeat: Lists['agentStatusHeartbeat']
  readonly teammateWorkspaceFrames: Lists['teammateWorkspaceFrames']
  readonly sessionTabListOwners: Lists['sessionTabListOwners']
  readonly mobileSessionTabListeners: Lists['mobileSessionTabListeners']
  readonly clientTabLists: Lists['clientTabLists']
  readonly callerTabLists: CallerTabLists
  readonly hostedPageLists: HostedPageListDelivery
  readonly sessionTabsInventoryPublication: Lists['sessionTabsInventoryPublication']
  readonly sessionTabsInventory: Lists['sessionTabsInventory']
  readonly sessionTabsPublication: Lists['sessionTabsPublication']
  readonly agentSenderFrames: Lists['agentSenderFrames']
  readonly sessionTitles: Lists['sessionTitles']
  readonly rendererStatusBatches: RendererStatusBatches
  readonly rendererStatusMembership: Lists['rendererStatusMembership']
  readonly ptyBackedSessionTabs: Lists['ptyBackedSessionTabs']
  readonly terminalSplitSources: Lists['terminalSplitSources']
  readonly pairedRendererTerminals: Lists['pairedRendererTerminals']
  readonly rendererTerminalRescue: Lists['rendererTerminalRescue']
  readonly mobileTerminalSurfaces: Lists['mobileTerminalSurfaces']
  readonly tabTerminals: Lists['tabTerminals']
  readonly publishedHeadlessTabs: Lists['publishedHeadlessTabs']
  readonly mainLayoutTabMoves: Lists['mainLayoutTabMoves']
  readonly mainLayoutRenames: Lists['mainLayoutRenames']
  readonly savedHeadlessTabs: Lists['savedHeadlessTabs']
  readonly queueChatTabChanges: Lists['queueChatTabChanges']
  readonly agentTabTitles: Lists['agentTabTitles']
  readonly editorTabHost: Lists['editorTabHost']

  // Recreated path ids need occupant fences against pre-delete renderer frames.
  // Clear on successor instance acceptance; identity-less frames remain renderer-generation-fenced.
  private readonly removedMobileSessionWorktreeIds = new Map<string, RemovedMobileSessionWorktree>()
  /** Set during an in-flight graph install, so row writes record who resolved their titles before. */
  private activeScopedTitleAuthority: ScopedTitleAuthorityObserver | null = null
  private readonly clientHostedPageReconciliation = new ClientHostedPageReconciliationWindow(
    Date.now()
  )
  private readonly lists: HeldTabLists
  private readonly wired: TabListCollaborators
  private readonly workspaceTabObservers: WorkspaceTabObservers

  constructor(private readonly deps: SessionTabListsDeps) {
    const titleAuthority = () => this.activeScopedTitleAuthority
    this.lists = new HeldTabLists(deps, {
      titleAuthority,
      stored: (...stored) => this.wired.conversationTitles.snapshotStored(...stored)
    })
    this.mobileSessionTabsByWorktree = this.lists.byWorkspace
    this.wired = createTabListCollaborators(deps, this, {
      lists: this.lists,
      hostedPages: this.clientHostedPageReconciliation,
      removedFences: this.removedMobileSessionWorktreeIds,
      titleAuthority
    })
    const { offered } = this.wired
    this.agentStatusHeartbeat = offered.agentStatusHeartbeat
    this.teammateWorkspaceFrames = offered.teammateWorkspaceFrames
    this.sessionTabListOwners = offered.sessionTabListOwners
    this.mobileSessionTabListeners = offered.mobileSessionTabListeners
    this.clientTabLists = offered.clientTabLists
    this.callerTabLists = offered.callerTabLists
    this.hostedPageLists = offered.hostedPageLists
    this.sessionTabsInventoryPublication = offered.sessionTabsInventoryPublication
    this.sessionTabsInventory = offered.sessionTabsInventory
    this.sessionTabsPublication = offered.sessionTabsPublication
    this.agentSenderFrames = offered.agentSenderFrames
    this.sessionTitles = offered.sessionTitles
    this.rendererStatusBatches = offered.rendererStatusBatches
    this.rendererStatusMembership = offered.rendererStatusMembership
    this.ptyBackedSessionTabs = offered.ptyBackedSessionTabs
    this.terminalSplitSources = offered.terminalSplitSources
    this.pairedRendererTerminals = offered.pairedRendererTerminals
    this.rendererTerminalRescue = offered.rendererTerminalRescue
    this.mobileTerminalSurfaces = offered.mobileTerminalSurfaces
    this.tabTerminals = offered.tabTerminals
    this.publishedHeadlessTabs = offered.publishedHeadlessTabs
    this.mainLayoutTabMoves = offered.mainLayoutTabMoves
    this.mainLayoutRenames = offered.mainLayoutRenames
    this.savedHeadlessTabs = offered.savedHeadlessTabs
    this.queueChatTabChanges = offered.queueChatTabChanges
    this.agentTabTitles = offered.agentTabTitles
    this.editorTabHost = offered.editorTabHost
    this.workspaceTabObservers = new WorkspaceTabObservers(
      () => deps.host.store,
      () => deps.layout.remoteServerLayouts
    )
    this.sessionTabsPublication.onPublished((worktreeIds) => {
      for (const worktreeId of worktreeIds) {
        this.workspaceTabObservers.notifyLocal(worktreeId)
      }
    })
  }

  storeMobileSessionSnapshot(...rows: ArgumentsOf<'storeMobileSessionSnapshot'>) {
    return this.lists.store(...rows)
  }

  bumpMobileSessionSnapshotVersion(worktreeId: string, stored: RuntimeMobileSessionTabsSnapshot) {
    return this.lists.bumpVersion(worktreeId, stored)
  }

  syncMobileSessionTabs(...report: ArgumentsOf<'syncMobileSessionTabs'>): Set<string> {
    return installWindowTabLists(this.deps, this.wired.installable, ...report)
  }

  swapTitleAuthority(next: ScopedTitleAuthorityObserver | null) {
    const previous = this.activeScopedTitleAuthority
    this.activeScopedTitleAuthority = next
    return previous
  }

  fenceRemovedTabList(worktreeId: string, removal: RemovedMobileSessionWorktree): void {
    this.removedMobileSessionWorktreeIds.set(worktreeId, removal)
  }

  hydrateHeadlessMobileSessionTabsFromWorkspaceSession(
    ...rows: ArgumentsOf<'hydrateHeadlessMobileSessionTabsFromWorkspaceSession'>
  ): Set<string> {
    return this.wired.hydration.hydrate(...rows)
  }

  // Lists main writes from its own layout.

  mainSurfacesHost() {
    return this.wired.mainOwned.surfacesHost()
  }

  withMainSurfaces(...[windowId, graph, republished]: ArgumentsOf<'withMainSurfaces'>) {
    return this.wired.mainOwned.withMainSurfaces(windowId, graph, republished ?? false)
  }

  mainWritesSessionRows(worktreeId: string): boolean {
    return this.deps.mainSurfaces.publisher().writesRowsOf(worktreeId)
  }

  captureMainOwnership(): (worktreeId: string) => boolean {
    return this.wired.mainOwned.captureOwnership()
  }

  refreshMainOwnedRows(only?: Iterable<string>): void {
    this.deps.mainSurfaces.publisher().refreshOwnedRows(only)
  }

  readonly mainOwnedViewReported = (workspaces: Iterable<string>): void => {
    this.refreshMainOwnedRows(workspaces)
  }

  mainRowsEpoch(previous: string | undefined): string {
    return this.wired.mainOwned.rowsEpoch(previous)
  }

  // Telling clients.

  onMobileSessionTabsChanged(...listener: Parameters<MobileSessionTabListeners['subscribe']>) {
    return this.mobileSessionTabListeners.subscribe(...listener)
  }

  notifyMobileSessionTabsChanged(worktreeId?: string, change?: 'metadata'): void {
    if (worktreeId) {
      this.wired.announcements.changed(worktreeId, change)
    } else {
      this.wired.announcements.allChanged()
      this.workspaceTabObservers.notifyLocal(null)
    }
  }

  notifyMobileSessionTabsRemoved(worktreeId: string): void {
    this.wired.removals.announce(worktreeId)
    this.workspaceTabObservers.notifyLocal(worktreeId)
  }

  onWorkspaceTabsChanged(listener: WorkspaceTabsChangedListener): () => void {
    return this.workspaceTabObservers.subscribe(listener)
  }

  readRemoteLayoutWorkspace(environmentId: string, worktreeId: string) {
    return this.workspaceTabObservers.readRemoteLayoutWorkspace(environmentId, worktreeId)
  }

  readRemotePublishedLayout(environmentId: string, worktreeId: string) {
    return this.workspaceTabObservers.readRemotePublishedLayout(environmentId, worktreeId)
  }

  emitMobileSessionTabsSnapshot(snapshot: RuntimeMobileSessionTabsSnapshot): void {
    this.wired.announcements.emit(snapshot)
    this.workspaceTabObservers.notifyLocal(snapshot.worktree)
  }

  publishSessionTabs(worktreeId: string, snapshot: RuntimeMobileSessionTabsSnapshot): void {
    this.wired.announcements.storeAndEmit(worktreeId, snapshot)
    this.workspaceTabObservers.notifyLocal(worktreeId)
  }

  republishMobileSessionTabsSnapshot(worktreeId: string): void {
    this.wired.announcements.republish(worktreeId)
  }

  touchSessionTabList(list: TabListRef, options?: TabListTouch): void {
    this.wired.touches.touch(list, options)
  }

  touchMobileSessionSnapshotsForPty(ptyId: string, options?: { immediate?: boolean }): void {
    this.wired.touches.touchForPty(ptyId, options)
  }

  scheduleSessionTabListAgentStatusHeartbeat(list: TabListRef, paneKey?: string): void {
    this.wired.touches.scheduleStatusHeartbeat(list, paneKey)
  }

  refreshAgentSenderAssociations(): Promise<void> {
    return this.agentSenderFrames.refreshAssociations()
  }

  /** The RPC server owns the pairing key clients authenticate this host by. */
  setAgentSenderPeerKey(read: () => string | null): void {
    this.deps.agents.agentProjections.setPeerKey(read)
  }

  /** Desktop main: rows main writes take the OS appearance for the `system` theme, as a window's did. */
  followSystemAppearance(
    ...appearance: Parameters<HostMobileTerminalTheme['followSystemAppearance']>
  ) {
    this.wired.theme.followSystemAppearance(...appearance)
  }

  // Reading a list as a client sees it.

  listMobileSessionTabs(...listed: ArgumentsOf<'listMobileSessionTabs'>) {
    return this.wired.listing.list(...listed)
  }

  getMobileSessionTabsForWorktree(...listed: ArgumentsOf<'getMobileSessionTabsForWorktree'>) {
    return this.wired.frames.read(...listed)
  }

  toMobileSessionTabsResult(...rows: ArgumentsOf<'toMobileSessionTabsResult'>) {
    return this.wired.projection.toResult(...rows)
  }

  getMobileSessionProjectionHost(...lookup: ArgumentsOf<'getMobileSessionProjectionHost'>) {
    return this.wired.projection.captureHost(...lookup)
  }

  withSessionTabsHolds(...held: ArgumentsOf<'withSessionTabsHolds'>) {
    return this.wired.frames.withHolds(...held)
  }

  savedWorkspaceTabs(workspaceId: string) {
    return this.wired.projection.savedWorkspaceTabs(workspaceId)
  }

  getMobileSessionTabsContentRevision(
    ...revision: Parameters<MobileSessionSnapshotsByWorktree['contentRevisionForSnapshot']>
  ): number | undefined {
    return this.mobileSessionTabsByWorktree.contentRevisionForSnapshot(...revision)
  }

  getListedBrowserTabsByPageId(
    ...[list, readEngineTabs]: ArgumentsOf<'getListedBrowserTabsByPageId'>
  ) {
    return listedBrowserTabsByPageId(this.deps, list, readEngineTabs)
  }

  // Whose list, and whose devices.

  /** Reads the saved lists and devices' picks, and keeps both saved in their one field. */
  wireSessionTabLists(persisted: PersistedMobileClientTabSelections | undefined): void {
    wirePageHolders(this.deps)
    this.sessionTabListOwners.attach(persisted)
  }

  personTabListOf(person: TabPerson, worktreeId: string): string {
    return personTabListOf(this.deps.host.store?.getBots() ?? [], worktreeId, person)
  }

  homeTabListOf(person: TabPerson, worktreeId: string) {
    return homeTabListOf(person, worktreeId, this.deps.host.store?.getBots() ?? [])
  }

  getStatusTabList(identity: Parameters<StatusTabListLookup['find']>[0]) {
    return this.wired.statusTabLists.find(identity)
  }

  migrateClientSessionTabSelections(worktreeIds: readonly (readonly [string, string])[]): void {
    this.clientSessionTabSelections.migrateWorktrees(worktreeIds)
  }

  observeClientHostedPageSnapshots(...observed: Parameters<HostedPageListDelivery['observe']>) {
    this.hostedPageLists.observe(...observed)
  }

  forgetClientHostedPageObservation(
    ...observed: Parameters<ClientHostedPageReconciliationWindow['forgetObservation']>
  ): void {
    this.clientHostedPageReconciliation.forgetObservation(...observed)
  }

  forgetClientNavigationState(clientNavigationId: string): void {
    this.clientSessionTabSelections.forgetClient(clientNavigationId)
    this.clientHostedPageReconciliation.forgetClient(clientNavigationId)
  }

  // Finding a tab, its workspace and its terminals.

  editorOpenGroupFor(worktreeId: string): string | undefined {
    return editorOpenGroup(this.deps, worktreeId)
  }

  findWorkspaceForTab(tabId: string) {
    return this.wired.finder.ofTab(tabId)
  }

  findWorkspaceForPty(ptyId: string) {
    return this.wired.finder.ofPty(ptyId)
  }

  findWorkspaceForBrowserPage(browserPageId: string) {
    return this.wired.finder.ofBrowserPage(browserPageId)
  }

  /** Whether a terminal could live on a known host the local census never asks. */
  knowsNonLocalTerminalHost(): boolean {
    return this.deps.records.terminalHostScope.knowsHostOutside(new Set([LOCAL_EXECUTION_HOST_ID]))
  }

  async refreshMobileSessionPtyRecords(targetWorktreeId: string | null = null) {
    const inventory = await this.wired.ptyRecords.refresh(targetWorktreeId)
    return inventory ? new Set(inventory.livePtyIds) : null
  }

  getPtyIdsForExplicitTabClose(worktreeId: string, tabId: string): string[] {
    return this.tabTerminals.ptyIdsOf(worktreeId, tabId)
  }

  findPtyForMobileTerminalTab(...row: ArgumentsOf<'findPtyForMobileTerminalTab'>) {
    return this.wired.projection.createPtyLookup().findPty(...row)
  }

  getMobileTerminalLeafPtyIds(tab: RuntimeMobileSessionTerminalTab): string[] {
    return [tab.ptyId, tab.parentLayout?.ptyIdsByLeafId?.[tab.leafId]].filter(
      (id): id is string => typeof id === 'string' && id.length > 0
    )
  }

  getMobileTerminalPaneKey(tab: RuntimeMobileSessionTerminalTab): string {
    return mobileTerminalTabPaneKey(tab)
  }
}
