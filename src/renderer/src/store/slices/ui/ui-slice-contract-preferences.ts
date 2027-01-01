import type { SidebarSection } from '../../../../../shared/sidebar-section-order'
import type { RetainedUpdateTarget } from './retained-update-target'
import type { StatusBarUsageFormat } from '../../../../../shared/status-bar/status-bar-usage-format'
import type { PersistedUIState } from '../../../../../shared/orca-profiles/persisted-ui-state-types'
import type { BrowserDevToolsDockLayout } from '../../../../../shared/browser/devtools/browser-devtools-dock'
import type {
  ActivityGroupBy,
  ActivityInboxStatusFilter,
  ThreadReadFilter
} from '../../../../../shared/agent-status/presentation/agents-view-thread-filters'
import type {
  AgentActivityDisplayMode,
  ManualRepoOrderEntry,
  ProjectOrderBy,
  StatusBarItem,
  WorktreeCardMode,
  WorktreeCardProperty,
  WorkspaceHostOrder,
  WorkspaceHostScope,
  VisibleWorkspaceHostIds
} from '../../../../../shared/ui-chrome/ui-chrome-types'
import type { UsagePercentageDisplay } from '../../../../../shared/agent-usage/display/usage-percentage-display'
import type { AutomationHostFilter } from '../../../../../shared/automations/ownership/automation-host-filter'
import type { WorkspaceStatusDefinition } from '../../../../../shared/worktree/types'
import type { WorkspacePortScanResult } from '../../../../../shared/workspace/ports/workspace-ports'
import type { CustomPet } from '../../../../../shared/pets/pet-types'
import type { ReleaseChannel } from '../../../../../shared/updater/release-channel'
import type { ChangelogData, UpdateStatus } from '../../../../../shared/updater/update-status-types'
import type { KeepChangesSnapshot } from '#shared/updater/keep-changes-update'
import type { StatusBarUsageMode } from '../../../../../shared/status-bar/status-bar-usage-mode'
import type { UsageMachine } from '../../../../../shared/agent-usage/display/usage-machine'
import type { PersistedUIWriteBaseline } from './persisted-ui-write-baseline'
import type { UISliceCore } from './ui-slice-contract-core'
import type { BotSidebarView } from '../../../../../shared/bots/sidebar/bot-sidebar-view'
import type { BotChatFold } from '../../../../../shared/bots/chat-tree/bot-chat-tree'
import type { BotGroupItemsScope } from '../../../../../shared/bots/groups/bot-group-items-scope'
import type { BotItemActivityMark } from '../../../../../shared/bots/items/bot-item-activity-marks'

export type UISlicePreferences = {
  gitGraphFiltersByWorktree?: PersistedUIState['gitGraphFiltersByWorktree']
  /** Which list the sidebar body shows. Navigator-only; does not change the active view. */
  sidebarBody: 'workspaces' | 'agents'
  setSidebarBody: (body: UISlicePreferences['sidebarBody']) => void
  groupBy: 'none' | 'workspace-status' | 'repo' | 'pr-status'
  setGroupBy: (g: UISlicePreferences['groupBy']) => void
  sortBy: 'name' | 'smart' | 'recent' | 'repo' | 'manual'
  setSortBy: (s: UISlicePreferences['sortBy']) => void
  projectOrderBy: ProjectOrderBy
  setProjectOrderBy: (p: ProjectOrderBy) => void
  showActiveOnly: boolean
  setShowActiveOnly: (v: boolean) => void
  showSleepingWorkspaces: boolean
  setShowSleepingWorkspaces: (v: boolean) => void
  workspaceHostScope: WorkspaceHostScope
  setWorkspaceHostScope: (scope: WorkspaceHostScope) => void
  visibleWorkspaceHostIds: VisibleWorkspaceHostIds
  setVisibleWorkspaceHostIds: (ids: VisibleWorkspaceHostIds) => void
  workspaceHostOrder: WorkspaceHostOrder
  setWorkspaceHostOrder: (ids: WorkspaceHostOrder) => void
  /** Automations page host filter, in stable form. Never written from an unhydrated catalog. */
  automationHostFilter: AutomationHostFilter
  setAutomationHostFilter: (filter: AutomationHostFilter) => void
  manualRepoOrder: ManualRepoOrderEntry[]
  hideDefaultBranchWorkspace: boolean
  setHideDefaultBranchWorkspace: (v: boolean) => void
  hideAutomationGeneratedWorkspaces: boolean
  setHideAutomationGeneratedWorkspaces: (v: boolean) => void
  hideCliCreatedWorkspaces: boolean
  setHideCliCreatedWorkspaces: (v: boolean) => void
  hideBotCreatedWorkspaces: boolean
  setHideBotCreatedWorkspaces: (v: boolean) => void
  botSidebarView: BotSidebarView
  setBotSidebarView: (patch: Partial<BotSidebarView>) => void
  /** The Bots section's host filter, this client's own; null lists every host's bots. */
  botsVisibleHostIds: VisibleWorkspaceHostIds
  setBotsVisibleHostIds: (ids: VisibleWorkspaceHostIds) => void
  botChatFolds: Record<string, BotChatFold>
  /** A chat's manual fold, shared by Activity and the sidebar; undefined while it folds by default. */
  botChatFold: (hostId: string, botId: string, chatId: string) => BotChatFold | undefined
  /** Null clears the manual choice, so the chat folds by its default again. */
  setBotChatFold: (hostId: string, botId: string, chatId: string, fold: BotChatFold | null) => void
  /** Groups whose Items tab was left on Everywhere, by `botRefKey`; the rest show their own work. */
  botGroupItemsEverywhere: readonly string[]
  setBotGroupItemsScope: (groupKey: string, scope: BotGroupItemsScope) => void
  /** Activity's marks on bots' Needs you items, keyed by `botItemActivityMarkKey`. */
  botItemActivityMarks: Record<string, BotItemActivityMark>
  /** Null deletes a mark; the rest replace theirs whole. */
  applyBotItemActivityMarks: (patch: Record<string, BotItemActivityMark | null>) => void
  /** What this device has sent its own marks to once (`activityMarkSeedKey`); only ever grows. */
  activityMarkSeeds: readonly string[]
  addActivityMarkSeed: (key: string) => void
  hideDetachedHeadWorkspaces: boolean
  setHideDetachedHeadWorkspaces: (v: boolean) => void
  hideWorkspacesFromOtherDevices: boolean
  setHideWorkspacesFromOtherDevices: (v: boolean) => void
  hidePoppedOutWorkspaces: boolean
  setHidePoppedOutWorkspaces: (v: boolean) => void
  alwaysShowDefaultBranchWorkspace: boolean
  setAlwaysShowDefaultBranchWorkspace: (v: boolean) => void
  explorerDisplayRootByWorktree: Record<string, string>
  showDotfilesByWorktree: Record<string, boolean>
  setExplorerDisplayRootForWorktree: (worktreeId: string, value: string) => void
  setShowDotfilesForWorktree: (worktreeId: string, showDotfiles: boolean) => void
  toggleShowDotfilesForWorktree: (worktreeId: string) => void
  /** Per-worktree notification mute. Missing entries inherit the default: not muted. */
  notificationsMutedByWorktree: Record<string, boolean>
  toggleWorktreeNotificationsMuted: (worktreeId: string) => void
  filterRepoIds: readonly string[]
  setFilterRepoIds: (ids: readonly string[]) => void
  /** Agents-view scope filters, independent from workspace navigation filters. */
  agentsVisibleHostIds: VisibleWorkspaceHostIds
  setAgentsVisibleHostIds: (ids: VisibleWorkspaceHostIds) => void
  agentsFilterRepoIds: readonly string[]
  setAgentsFilterRepoIds: (ids: readonly string[]) => void
  agentsHideWorkspacesFromOtherDevices: boolean
  setAgentsHideWorkspacesFromOtherDevices: (v: boolean) => void
  agentsHideAutomationGeneratedWorkspaces: boolean
  setAgentsHideAutomationGeneratedWorkspaces: (v: boolean) => void
  agentsHideCliCreatedWorkspaces: boolean
  setAgentsHideCliCreatedWorkspaces: (v: boolean) => void
  agentsShowChildAgents: boolean
  setAgentsShowChildAgents: (v: boolean) => void
  agentsCompactMode: boolean
  setAgentsCompactMode: (v: boolean) => void
  agentsShowSearch: boolean
  setAgentsShowSearch: (v: boolean) => void
  agentsReadFilter: ThreadReadFilter
  agentsReadFilterStartupState: 'pending' | 'overridden' | 'settled'
  setAgentsReadFilter: (v: ThreadReadFilter) => void
  agentsGroupBy: ActivityGroupBy
  setAgentsGroupBy: (v: ActivityGroupBy) => void
  agentsCollapsedGroups: ReadonlySet<string>
  toggleAgentsCollapsedGroup: (key: string) => void
  /** Activity inbox status filter; kept while Activity is closed so reopening it shows the same filter. */
  activityInboxStatusFilter: ActivityInboxStatusFilter
  setActivityInboxStatusFilter: (v: ActivityInboxStatusFilter) => void
  collapsedGroups: Set<string>
  toggleCollapsedGroup: (key: string) => void
  setCollapsedGroups: (keys: Set<string>) => void
  worktreeCardProperties: WorktreeCardProperty[]
  _worktreeCardModeDefaulted: boolean
  setWorktreeCardMode: (mode: WorktreeCardMode) => void
  setWorktreeCardProperties: (properties: readonly WorktreeCardProperty[]) => void
  showAgentModels: boolean
  setShowAgentModels: (show: boolean) => void
  agentActivityDisplayMode: AgentActivityDisplayMode
  setAgentActivityDisplayMode: (mode: AgentActivityDisplayMode) => void
  workspaceStatuses: WorkspaceStatusDefinition[]
  setWorkspaceStatuses: (statuses: WorkspaceStatusDefinition[]) => void
  /** Each paired runtime host's own columns, keyed by environment id; never persisted locally. */
  hostWorkspaceStatuses: Readonly<Record<string, readonly WorkspaceStatusDefinition[]>>
  fetchHostWorkspaceStatuses: (environmentId: string) => Promise<void>
  clearHostWorkspaceStatuses: (environmentIds: readonly string[]) => void
  workspaceBoardOpacity: number
  setWorkspaceBoardOpacity: (opacity: number) => void
  workspaceBoardColumnWidth: number
  setWorkspaceBoardColumnWidth: (width: number) => void
  /** Dragged size of the sidebar Bots section; null keeps the default 40% cap. */
  sidebarBotsHeight: number | null
  /** The Bots height is the section's real height; false means it is only a maximum. */
  sidebarBotsHeightIsExact: boolean
  sidebarThreadsHeight: number | null
  /** The Threads height was dragged with the Projects list out of view, so it must leave that list room. */
  sidebarThreadsSizedWithoutProjects: boolean
  /** One write for both: each write echoes every saved height back, so two would undo each other. */
  setSidebarSectionHeights: (heights: {
    bots?: number | null
    threads?: number | null
    botsHeightIsExact?: boolean
    threadsSizedWithoutProjects?: boolean
  }) => void
  sidebarProjectsFirst: boolean
  sidebarThreadsPosition: number
  swapSidebarSections: (a: SidebarSection, b: SidebarSection) => void
  syncTaskStatusFromWorkspaceBoard: boolean
  setSyncTaskStatusFromWorkspaceBoard: (enabled: boolean) => void
  /** Transient: the in-window Agent Dashboard companion drawer is open. Not persisted. */
  agentDashboardDrawerOpen: boolean
  setAgentDashboardDrawerOpen: (open: boolean) => void
  /** Transient: workspace of the agent open in the drawer's dialog, or null. */
  agentDashboardDialogWorktreeId: string | null
  setAgentDashboardDialogWorktreeId: (worktreeId: string | null) => void
  statusBarItems: StatusBarItem[]
  toggleStatusBarItem: (item: StatusBarItem) => void
  statusBarVisible: boolean
  setStatusBarVisible: (v: boolean) => void
  usagePercentageDisplay: UsagePercentageDisplay
  setUsagePercentageDisplay: (display: UsagePercentageDisplay) => void
  statusBarUsageMode: StatusBarUsageMode
  setStatusBarUsageMode: (mode: StatusBarUsageMode) => void
  usageMachine: UsageMachine
  setUsageMachine: (machine: UsageMachine) => void
  statusBarUsageFormat: StatusBarUsageFormat
  setStatusBarUsageFormat: (format: StatusBarUsageFormat) => void
}

export type UISliceSurfaces = {
  workspacePortScan: { key: string; result: WorkspacePortScanResult } | null
  workspacePortScansByKey: Record<string, WorkspacePortScanResult>
  /** Running refreshes per scan key; idle keys are absent. */
  workspacePortScanRefreshCountsByKey: Record<string, number>
  setWorkspacePortScan: (scan: { key: string; result: WorkspacePortScanResult } | null) => void
  setWorkspacePortScanProjection: (
    scan: { key: string; result: WorkspacePortScanResult } | null
  ) => void
  replaceWorkspacePortScans: (
    scansByKey: Record<string, WorkspacePortScanResult>,
    projection: { key: string; result: WorkspacePortScanResult } | null
  ) => void
  setWorkspacePortScanForKey: (key: string, result: WorkspacePortScanResult | null) => void
  /** Pair every true with a false; the key stays busy until all its overlapping refreshes end. */
  setWorkspacePortScanRefreshing: (scanKey: string, refreshing: boolean) => void
  /** Persisted pet visibility, independent of the experimentalPet render gate. */
  petVisible: boolean
  setPetVisible: (v: boolean) => void
  /** Which pet is active — a bundled id or a custom UUID. Persisted via PersistedUIState. */
  petId: string
  setPetId: (id: string) => void
  /** User-uploaded pet images. Metadata only — bytes live in main's userData. */
  customPets: CustomPet[]
  addCustomPet: (model: CustomPet) => void
  removeCustomPet: (id: string) => void
  /** Square CSS-pixel size so imported sprites can be resized. */
  petSize: number
  setPetSize: (size: number) => void
  /** Persisted choice; a machine that cannot show the pet's own window still draws it inside Orca. */
  petOutsideWindow: boolean
  setPetOutsideWindow: (outside: boolean) => void
  pendingRevealWorktree: UISliceCore['pendingRevealWorktree']
  pendingRevealSidebarRow: UISliceCore['pendingRevealSidebarRow']
  revealWorktreeInSidebar: UISliceCore['revealWorktreeInSidebar']
  revealSidebarRow: UISliceCore['revealSidebarRow']
  clearPendingRevealWorktreeId: (expected?: UISliceCore['pendingRevealWorktree']) => void
  clearPendingRevealSidebarRow: (expected?: UISliceCore['pendingRevealSidebarRow']) => void
  // Why: cleared by the diff decorator after it reveals the line, so the same id can be requested again without a stale value.
  scrollToDiffCommentId: string | null
  setScrollToDiffCommentId: (id: string | null) => void
  /** Floating cwd resolved like runtime session cwd; null until resolved. */
  floatingWorkspacePath: string | null
  setFloatingWorkspacePath: (path: string | null) => void
  /** Whether the floating workspace overlay is open; on screen only while the feature is enabled too. */
  floatingWorkspacePanelOpen: boolean
  setFloatingWorkspacePanelOpen: (open: boolean) => void
  floatingWorkspaceEnabledForWindow: boolean
  openFloatingWorkspaceForWindow: () => void
  hideFloatingWorkspaceForWindow: () => void
}

export type UISlicePersistence = {
  persistedUIReady: boolean
  /** Last hydrated/flushed values; debounced persistence diffs here to write only this client’s edits (STA-5781). */
  persistedUIWriteBaseline: PersistedUIWriteBaseline | null
  /** Preserve local values during in-flight writes so echoes cannot revert newer flip-backs. */
  persistedUIWriteInFlightCounts: Partial<Record<keyof PersistedUIWriteBaseline, number>>
  /** Baseline hydration generation fences old acks so they cannot erase intervening remote writes. */
  persistedUIWriteBaselineGeneration: number
  notePersistedUIWriteStarted: (fields: readonly (keyof PersistedUIWriteBaseline)[]) => void
  /** Settle an in-flight write: fold the acked patch into the baseline (null = rejected, leaving the fields dirty so the next change re-flushes them). */
  notePersistedUIWriteSettled: (
    fields: readonly (keyof PersistedUIWriteBaseline)[],
    flushed: Partial<PersistedUIWriteBaseline> | null,
    options?: { sentAtGeneration: number }
  ) => void
  uiZoomLevel: number
  setUIZoomLevel: (level: number) => void
  editorFontZoomLevel: number
  setEditorFontZoomLevel: (level: number) => void
  /** Per-window native chat text size override in secondary windows; null in main. */
  nativeChatFontSize: number | null
  setNativeChatFontSize: (size: number | null) => void
  hydratePersistedUI: (
    ui: PersistedUIState,
    source?: 'startup' | 'startup-fallback' | 'sync'
  ) => void
  updateStatus: UpdateStatus
  retainedUpdateTarget: RetainedUpdateTarget | null
  setUpdateStatus: (status: UpdateStatus) => void
  // Why: cache last-'available' changelog so the card keeps rich content while downloading; cleared on idle/checking to avoid staleness.
  updateChangelog: ChangelogData | null
  // Why: UpdateCard is lazy-loaded and may miss the transient checking status; hold manual-check intent until a terminal state consumes it.
  updateUserInitiatedCycle: boolean
  // Why: Settings shows its own update failures inline, so the sidebar skips runs started there.
  updateSettingsRun: 'requested' | 'running' | null
  setUpdateStartedInSettings: (startedInSettings: boolean) => void
  dismissedUpdateVersion: string | null
  dismissUpdate: (versionOverride?: string) => void
  clearDismissedUpdateVersion: () => void
  /** Sign-out event id (or legacy app version) for which the sign-out notice was seen or dismissed. */
  dismissedUnexpectedSignoutVersion: string | null
  unexpectedSignoutDismissedVersions: string[]
  dismissUnexpectedSignoutCard: (version: string) => void
  /** Dev-only channel override; null follows the running build's own channel. */
  releaseChannelOverride: ReleaseChannel | null
  setReleaseChannelOverride: (channel: ReleaseChannel | null) => void
  // Ephemeral disclosure state; setUpdateStatus initializes it when the phase or error actionability changes.
  updateCardCollapsed: boolean
  setUpdateCardCollapsed: (collapsed: boolean) => void
  updateReassuranceSeen: boolean
  /** Null unless this app was packaged from source. */
  keepChangesUpdate: KeepChangesSnapshot | null
  /** Hidden until its phase changes or the user asks for the update again. */
  keepChangesCardHidden: boolean
  hideKeepChangesCard: () => void
  setKeepChangesUpdate: (snapshot: KeepChangesSnapshot | null) => void
  markUpdateReassuranceSeen: () => void
  seenMacosUpdateRequirement: string | null
  markMacosUpdateRequirementSeen: (minimumMacosVersion: string) => void
  /** True on the launch where the OSC 52 default-on migration overrode a persisted `false`. */
  osc52ClipboardDefaultOnNoticePending: boolean
  clearOsc52ClipboardDefaultOnNotice: () => void
  isFullScreen: boolean
  setIsFullScreen: (v: boolean) => void
  /** URL opened when a new browser tab is created. Null = blank tab (default). */
  browserDefaultUrl: string | null
  setBrowserDefaultUrl: (url: string | null) => void
  browserDefaultSearchEngine: 'google' | 'duckduckgo' | 'bing' | 'kagi' | null
  setBrowserDefaultSearchEngine: (engine: 'google' | 'duckduckgo' | 'bing' | 'kagi' | null) => void
  browserDefaultZoomLevel: number
  setBrowserDefaultZoomLevel: (level: number) => void
  browserKagiSessionLink: string | null
  setBrowserKagiSessionLink: (link: string | null) => void
  browserDevToolsDock: BrowserDevToolsDockLayout
  setBrowserDevToolsDock: (layout: BrowserDevToolsDockLayout) => void
  browserExtensionSidePanelWidth: number
  setBrowserExtensionSidePanelWidth: (width: number) => void
}
