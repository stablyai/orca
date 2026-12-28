import type { BrowserTabInfo } from '#shared/browser/runtime/runtime-browser-contracts'
import type { PersistedMobileClientTabSelections } from '#shared/orca-profiles/persisted-state-types'
import type { RuntimeMobileSessionTerminalTab } from '#shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import type {
  RuntimeMobileSessionTabsPublication,
  RuntimeMobileSessionTabsResult,
  RuntimeMobileSessionTabsSnapshot,
  RuntimeRendererSyncWindowGraph,
  RuntimeSyncWindowGraph
} from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import type { Tab } from '#shared/workspace-layout/tab-groups/tab-types'
import type { LayoutApplyReply } from '#shared/workspace-layout/workspace-layout-command-types'
import type { TabPerson, TeammateTabListKey } from '../../../bots/team-share/teammate-rules'
import type { PaneAgents } from '../../agent-session/status/pane-agents-contract'
import type { RemoteLayoutSnapshotWorkspace } from '#shared/remote-runtime/session-graph/remote-layout-snapshot'
import type { WorkspaceTabsChangedListener } from './workspace-tab-observers'
import type { RuntimeBrowser } from '../../browser/runtime-browser-contract'
import type { RuntimeNotifier } from '../../client/events/runtime-notifier-contract'
import type { ClientSessionTabSelectionStore } from '../../client/navigation/client-session-tab-selection'
import type { RuntimeHost } from '../../construction/runtime-host-contract'
import type {
  AcceptedRendererMobileSnapshot,
  PendingMobileTerminalCreate,
  RemovedMobileSessionWorktree,
  ScopedTitleAuthorityObserver
} from '../../construction/runtime-session-state-types'
import type { Late } from '../../parts/late'
import type { RendererStatusMembership } from '../../session-graph/renderer-status-membership'
import type { WindowGraph } from '../../session-graph/window-graph-contract'
import type { buildListedBrowserTabsByPageId } from '../../session-lifecycle/projection/headless-browser-tab-persisted-props'
import type { MobileTerminalPtyLookup } from '../../session-lifecycle/projection/mobile-terminal-pty-lookup'
import type { RuntimeMobileSessionProjectionHost } from '../../session-lifecycle/projection/runtime-mobile-session-projection-contract'
import type { MobileSessionTabsAgentStatusHeartbeat } from '../../session-lifecycle/publication/mobile-session-tabs-agent-status-heartbeat'
import type { SidebarInputs } from '../../sidebar-inputs/sidebar-inputs-contract'
import type { TabTerminals } from '../../terminal/focus/tab-terminals'
import type { TerminalSplitSources } from '../../terminal/launch/terminal-split-sources'
import type { AgentGeneratedTabTitles } from '../../terminal/layout/agent-generated-tab-titles'
import type { WindowLayoutCommand } from '../../terminal/layout/runtime-layout-apply'
import type { PtyHost } from '../../terminal/lifecycle/pty-host-contract'
import type { PtyRegistry } from '../../terminal/lifecycle/pty-registry-contract'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'
import type { TerminalRecords } from '../../terminal/records/terminal-records-contract'
import type { MainSurfaces } from '../../terminal/surface/main-surfaces-contract'
import type { MainTerminalSurfacesHost } from '../../terminal/surface/main-terminal-surfaces-host'
import type { MobileTerminalSurfaces } from '../../terminal/view/mobile-terminal-surfaces'
import type { RuntimeWindow } from '../../window-ownership/runtime-window-contract'
import type { WorkspaceLayouts } from '../../workspace-layout/workspace-layouts-contract'
import type { WorkspaceLookups } from '../../workspaces/catalog/workspace-lookups-contract'
import type { SavedSessions } from '../../workspaces/session-hosts/saved-sessions-contract'
import type { StartupPrompts } from '../../workspaces/startup/startup-prompts-contract'
import type { ChatTabs } from '../chat/chat-tabs-contract'
import type { createRuntimeChatTabLayoutQueue } from '../chat/startup-chat-tab-batch'
import type { StructuredChatHost } from '../chat/structured-chat-host-contract'
import type { SessionTabsInventoryReader } from '../inventory/session-tabs-inventory'
import type { SessionTabsInventoryPublication } from '../inventory/session-tabs-inventory-publication'
import type { MainLayoutRenames } from '../layout/main-layout-renames'
import type { MainLayoutTabMoves } from '../layout/main-layout-session-tab-move'
import type { MainSessionTabRows } from '../layout/main-session-tab-rows'
import type { PublishedHeadlessTabs } from '../layout/published-headless-tabs'
import type { SavedHeadlessTabs } from '../layout/saved-headless-tabs'
import type { ClientTabListReads } from '../person/client-tab-list-reads'
import type { SessionTabListOwners } from '../person/session-tab-list-owners'
import type { TeammateWorkspaceFrames } from '../person/teammate-workspace-frame'
import type { ClosedTabReopenStack } from '../reopen/closed-tab-reopen-stack'
import type { HeadlessTabHydration } from '../restoration/headless-tab-hydration'
import type { PairedRendererTerminals } from '../restoration/paired-renderer-terminals'
import type { RendererTerminalRescue } from '../restoration/renderer-session-terminal-rescue'
import type { AgentSenderFrames } from './agent-sender-frames'
import type { MobileSessionSnapshotsByWorktree } from './mobile-session-snapshots-by-worktree'
import type { MobileSessionTabListeners } from './mobile-session-tab-listeners'
import type { PtyBackedSessionPublication } from './pty-backed-session-publication'
import type { SessionTabsPublication } from './session-tabs-publication'
import type { SessionTitlePublishers } from './session-title-publisher'

/** The published tab list of each workspace. */
export type SessionTabLists = {
  readonly mobileSessionTabsByWorktree: MobileSessionSnapshotsByWorktree
  readonly acceptedWindowSnapshots: Map<string, AcceptedRendererMobileSnapshot>
  readonly clientSessionTabSelections: ClientSessionTabSelectionStore
  readonly pendingTerminalCreates: Map<string, PendingMobileTerminalCreate>
  readonly agentStatusHeartbeat: MobileSessionTabsAgentStatusHeartbeat
  readonly teammateWorkspaceFrames: TeammateWorkspaceFrames
  readonly sessionTabListOwners: SessionTabListOwners
  readonly mobileSessionTabListeners: MobileSessionTabListeners
  readonly clientTabLists: ClientTabListReads
  readonly editorTabHost: {
    getNotifier: () => RuntimeNotifier | null
    applyLayoutCommand: (command: WindowLayoutCommand) => Promise<LayoutApplyReply>
    groupFor: (id: string) => string | undefined
    publishHeadlessTabs: (id: string) => void
  }
  readonly sessionTabsInventoryPublication: SessionTabsInventoryPublication
  readonly rendererStatusMembership: RendererStatusMembership
  readonly mainOwnedViewReported: (workspaces: Iterable<string>) => void
  readonly ptyBackedSessionTabs: PtyBackedSessionPublication
  readonly sessionTitles: SessionTitlePublishers
  readonly sessionTabsInventory: SessionTabsInventoryReader
  readonly queueChatTabChanges: ReturnType<typeof createRuntimeChatTabLayoutQueue>
  readonly publishedHeadlessTabs: PublishedHeadlessTabs
  readonly mainLayoutTabMoves: MainLayoutTabMoves
  readonly mainLayoutRenames: MainLayoutRenames
  readonly savedHeadlessTabs: SavedHeadlessTabs
  /** Public for the pane adoption a window's attach runs. */
  readonly terminalSplitSources: TerminalSplitSources
  readonly pairedRendererTerminals: PairedRendererTerminals
  readonly rendererTerminalRescue: RendererTerminalRescue
  readonly mobileTerminalSurfaces: MobileTerminalSurfaces
  readonly tabTerminals: TabTerminals
  readonly agentTabTitles: AgentGeneratedTabTitles
  readonly agentSenderFrames: AgentSenderFrames
  readonly sessionTabsPublication: SessionTabsPublication
  /** User-closed tabs of main-owned workspaces, for reopen. In memory only. */
  readonly closedTabs: ClosedTabReopenStack

  /** For one graph install; returns the previous observer, which the installer puts back. */
  swapTitleAuthority(next: ScopedTitleAuthorityObserver | null): ScopedTitleAuthorityObserver | null
  /** Version-only bump for an already-stored snapshot without re-projecting main order or retirement proofs. */
  bumpMobileSessionSnapshotVersion(
    worktreeId: string,
    stored: RuntimeMobileSessionTabsSnapshot
  ): RuntimeMobileSessionTabsSnapshot
  /** A window still publishing the removed list must not bring it back. */
  fenceRemovedTabList(worktreeId: string, removal: RemovedMobileSessionWorktree): void
  /** Reads the saved lists and devices' picks, and keeps both saved in their one field. */
  wireSessionTabLists(persisted: PersistedMobileClientTabSelections | undefined): void
  /** The workspace a person's tab write lands in (`personTabListOf`). */
  personTabListOf(person: TabPerson, worktreeId: string): string
  /** The list a person's write lands in, in this workspace. */
  homeTabListOf(person: TabPerson, worktreeId: string): 'host' | TeammateTabListKey
  editorOpenGroupFor(worktreeId: string): string | undefined
  /** The window's graph with main's own panes merged across all live windows. */
  withMainSurfaces(
    windowId: number,
    graph: RuntimeSyncWindowGraph | RuntimeRendererSyncWindowGraph,
    republishedByMain?: boolean
  ): RuntimeSyncWindowGraph
  mainWritesSessionRows(worktreeId: string): boolean
  captureMainOwnership(): (worktreeId: string) => boolean
  /** Main's rows of the workspaces it owns, after a window graph or a client's view report. */
  refreshMainOwnedRows(only?: Iterable<string>): void
  mainRowsEpoch(previous: string | undefined): string
  /** What main's panes and rows are built from; read once, as their publisher is made. */
  mainSurfacesHost(): MainTerminalSurfacesHost
  hydrateHeadlessMobileSessionTabsFromWorkspaceSession: HeadlessTabHydration['hydrate']
  touchMobileSessionSnapshotsForPty(
    ptyId: string,
    options?: {
      immediate?: boolean
    }
  ): void
  emitMobileSessionTabsSnapshot(snapshot: RuntimeMobileSessionTabsSnapshot): void
  withSessionTabsHolds(
    result: RuntimeMobileSessionTabsResult,
    navigationId?: string
  ): RuntimeMobileSessionTabsResult
  refreshMobileSessionPtyRecords(targetWorktreeId?: string | null): Promise<Set<string> | null>
  listMobileSessionTabs(
    worktreeSelector: string,
    clientNavigationId?: string,
    options?: {
      includeInitialSurfaceLaunch?: true
      includeAgentSenders?: boolean
    }
  ): Promise<RuntimeMobileSessionTabsResult>
  republishMobileSessionTabsSnapshot(worktreeId: string): void
  publishSessionTabs(worktreeId: string, snapshot: RuntimeMobileSessionTabsSnapshot): void
  migrateClientSessionTabSelections(worktreeIds: readonly (readonly [string, string])[]): void
  getPtyIdsForExplicitTabClose(worktreeId: string, tabId: string): string[]
  storeMobileSessionSnapshot(
    worktreeId: string,
    snapshot: RuntimeMobileSessionTabsSnapshot,
    projectedOrder?: MainSessionTabRows
  ): RuntimeMobileSessionTabsSnapshot
  syncMobileSessionTabs(
    snapshots: RuntimeMobileSessionTabsPublication[] | undefined,
    unchangedWorktreeIds?: string[],
    resyncWorktreeIds?: Set<string>,
    rendererGeneration?: string | null,
    publishedSnapshots?: RuntimeMobileSessionTabsPublication[],
    onTitleAuthorityMutated?: (worktreeId: string) => void,
    absorbedAliases?: Map<string, string[]>,
    publisherWindowId?: number | null
  ): Set<string>
  notifyMobileSessionTabsRemoved(worktreeId: string): void
  notifyMobileSessionTabsChanged(worktreeId?: string, change?: 'metadata'): void
  onWorkspaceTabsChanged(listener: WorkspaceTabsChangedListener): () => void
  readRemoteLayoutWorkspace(
    environmentId: string,
    worktreeId: string
  ): RemoteLayoutSnapshotWorkspace | undefined
  refreshAgentSenderAssociations(): Promise<void>
  getMobileSessionTabsForWorktree(
    worktreeId: string,
    clientNavigationId?: string,
    options?: {
      includeInitialSurfaceLaunch?: true
      includeAgentSenders?: boolean
    }
  ): Promise<RuntimeMobileSessionTabsResult>
  /** Every browser tab clients see: running pages and saved tabs whose page starts on first consume. */
  getListedBrowserTabsByPageId(
    list: string,
    readEngineTabs?: Parameters<typeof buildListedBrowserTabsByPageId>[0]['readEngineTabs']
  ): Map<string, BrowserTabInfo>
  toMobileSessionTabsResult(
    snapshot: RuntimeMobileSessionTabsSnapshot,
    projectionHost?: RuntimeMobileSessionProjectionHost
  ): RuntimeMobileSessionTabsResult
  savedWorkspaceTabs(workspaceId: string): () => Tab[] | undefined
  getMobileSessionProjectionHost(
    ptyLookup?: MobileTerminalPtyLookup
  ): RuntimeMobileSessionProjectionHost
  findPtyForMobileTerminalTab(
    worktreeId: string,
    tab: RuntimeMobileSessionTerminalTab,
    options?: {
      allowWorktreeOnlyMatch?: boolean
    }
  ): RuntimePtyWorktreeRecord | null
  getMobileTerminalLeafPtyIds(tab: RuntimeMobileSessionTerminalTab): string[]
  getMobileTerminalPaneKey(tab: RuntimeMobileSessionTerminalTab): string
}

export type SessionTabListsDeps = {
  mainSurfaces: MainSurfaces
  window: RuntimeWindow
  host: RuntimeHost
  records: TerminalRecords
  catalog: WorkspaceLookups
  ptyHost: PtyHost
  sessions: SavedSessions
  agents: PaneAgents
  browser: RuntimeBrowser
  layout: WorkspaceLayouts

  chatHost: Late<StructuredChatHost, 'ensureStructuredAgentSessionHost'>
  chats: Late<ChatTabs, 'chatTabPerson' | 'structuredSessionStartup'>
  startupPrompts: Late<StartupPrompts, 'nativeChatDraftResolutions'>
  sidebar: Late<SidebarInputs, 'sidebarFacts'>
  registry: Late<PtyRegistry, 'recordPtyWorktree' | 'refreshRecordsWithInventory'>
  graph: Late<WindowGraph, 'installWindowGraph'>
}

/** What the runtime service offers its callers from here. */
export const SESSION_TAB_LISTS_API = [
  'callerTabLists',
  'clientTabLists',
  'findWorkspaceForBrowserPage',
  'findWorkspaceForPty',
  'findWorkspaceForTab',
  'followSystemAppearance',
  'forgetClientHostedPageObservation',
  'forgetClientNavigationState',
  'getMobileSessionTabsContentRevision',
  'getStatusTabList',
  'hostedPageLists',
  'hydrateHeadlessMobileSessionTabsFromWorkspaceSession',
  'knowsNonLocalTerminalHost',
  'listMobileSessionTabs',
  'migrateClientSessionTabSelections',
  'mobileSessionTabsByWorktree',
  'notifyMobileSessionTabsChanged',
  'observeClientHostedPageSnapshots',
  'onMobileSessionTabsChanged',
  'onWorkspaceTabsChanged',
  'readRemoteLayoutWorkspace',
  'refreshAgentSenderAssociations',
  'rendererStatusBatches',
  'scheduleSessionTabListAgentStatusHeartbeat',
  'sessionTabsInventory',
  'setAgentSenderPeerKey',
  'storeMobileSessionSnapshot',
  'teammateWorkspaceFrames',
  'terminalSplitSources',
  'touchSessionTabList'
] as const
