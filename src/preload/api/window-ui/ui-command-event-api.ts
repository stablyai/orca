import type { PtyManagementApi } from '../terminal/pty-management-api'
import type { ActivityMarkPatch } from '../../../shared/agent-status/activity-marks/activity-mark-patch'
import type { SleepingMailUiApi } from './ui-sleeping-mail-api'
import type { WslMoveTypingLockUiApi } from './ui-wsl-move-typing-lock-api'
import type {
  RuntimeEditorTabReveal,
  RuntimeFileOpenPosition
} from '../../../shared/file-access/runtime-editor-file-open'
import type { JiraQuickFilterState } from '../../../shared/jira/jira-quick-filters'
import type {
  JiraSavedFilterState,
  JiraSavedFilterMutation
} from '../../../shared/jira/jira-saved-filters'
import type { BrowserTabCreateRequest } from '../../../shared/browser/workspaces/browser-tab-create-request'
import type { MarkdownDocument } from '../../../shared/file-listing/file-document'
import type { PersistedUIState } from '../../../shared/orca-profiles/persisted-ui-state-types'
import type { TuiAgent } from '../../../shared/agent-launch/catalog/tui-agent'
import type {
  AgentLaunchTabPublishReply,
  AgentLaunchTabViewerRule,
  AgentLaunchTabPublishRequest
} from '../../../shared/agent-launch/contracts/agent-launch-tab-publication'
import type { UiActivateWorktreePayload } from './ui-activate-worktree-payload'
import type { AgentLaunchPaneVerdictEvent } from '../../../shared/agent-launch/contracts/agent-launch-pane-verdict'
import type { PaneLaunchRecipe } from '../../../shared/terminal/pty/lifecycle/terminal-attachment-launch-result'
import type {
  TerminalPaneMoveToNewTabReply,
  TerminalPaneMoveToNewTabRequest
} from '../../../shared/workspace-layout/terminal-topology/terminal-leaf-move'
import type {
  TerminalPaneRevealReply,
  TerminalPaneRevealRequest
} from '../../../shared/workspace-layout/terminal-surfaces/terminal-pane-reveal'
import type {
  AgentPaneActivityReply,
  AgentPaneActivityRequest
} from '../../../shared/agent-status/presentation/agent-list-status'
import type { RuntimeNavigationTarget } from '../../../shared/remote-runtime/session-graph/runtime-navigation'
import type {
  ProjectMovePauseMessage,
  ProjectMovePauseResponse
} from '../../../shared/project/move/project-move-pause'
import type { TerminalSurfaceCloseNotice } from '#shared/workspace-layout/terminal-surfaces/terminal-surface-close-target'
import type { FeatureInteractionId } from '../../../shared/feature-education/interactions/feature-interaction-catalog'
import type { KeybindingActionId } from '../../../shared/keybindings/types'
import type { AppMenuSelectionAction } from '../../../shared/ui-chrome/app-menu-selection-action'
import type { BrowserFindSource } from '../../../shared/browser/guest-lifecycle/browser-find-source'
import type {
  BrowserHistoryNavigateCommand,
  BrowserPageCommandTarget,
  BrowserPageTabShortcut
} from '../../../shared/browser/guest-lifecycle/browser-page-command-target'
import type { BrowserPageZoomCommand } from '../../../shared/browser/site-settings/browser-page-zoom'
import type {
  AgentProviderSessionMetadata,
  SleepingAgentLaunchConfig
} from '../../../shared/agent-session/lifecycle/agent-session-resume'
import type { TerminalPaneSplitSource } from '../../../shared/feature-education/feature-education-telemetry'
import type { RendererTerminalSplitRequest } from '../../../shared/workspace-layout/terminal-topology/renderer-terminal-split-request'
import type { RuntimeMobileSessionTabMove } from '../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type {
  RuntimeTerminalCreateRequestPayload,
  RuntimeTerminalPresentation
} from '../../../shared/terminal/runtime/runtime-terminal-contracts'
import type { TerminalTabCreateReply } from '../../../shared/workspace-layout/terminal-surfaces/terminal-reveal-identity'
import type {
  TerminalTabCloseRequest,
  TerminalTabCloseResponse
} from '../../../shared/workspace-layout/terminal-surfaces/terminal-tab-close'
import type {
  SessionTabCloseRequest,
  SessionTabCloseResponse
} from '../../../shared/workspace-layout/client-views/session-tab-close'
import type { WorkspaceSleepNotice } from '../../../shared/workspace/lifecycle/workspace-sleep'
import type {
  RemoteCliBrowserScopeQuery,
  RemoteCliBrowserScopeReply
} from '../../../shared/browser/client-hosting/desktop-browser-bridge-protocol'
import type { OpenInMainWindowRequest } from '../../../shared/window-ownership/main-window-view-request'
import type { AgentHeldForUnsentTextEvent } from '../../../shared/agent-accounts/usage-limited-switch'

export type CloseActiveTabPayload = { sourceId: string }

export type UiCommandEventApi = {
  /** Desktop only. */
  onAgentHeldForUnsentText?: (callback: (event: AgentHeldForUnsentTextEvent) => void) => () => void
  getJiraQuickFilters?: () => Promise<JiraQuickFilterState>
  setJiraQuickFilters?: (state: JiraQuickFilterState) => Promise<JiraQuickFilterState>
  getJiraSavedFilters?: () => Promise<JiraSavedFilterState>
  mutateJiraSavedFilters?: (mutation: JiraSavedFilterMutation) => Promise<JiraSavedFilterState>
  get: () => Promise<PersistedUIState>
  set: (args: Partial<PersistedUIState>) => Promise<void>
  /** Unlike web set, rejects transport failures so the diff writer retries unacknowledged patches. */
  setWithAck?: (args: Partial<PersistedUIState>) => Promise<void>
  /** Activity marks per key, so another device's change to a different key is never overwritten. Desktop only. */
  /** `live`: the panes open in this window, sent near the cap so eviction keeps their marks. */
  patchActivityMarks?: (patch: ActivityMarkPatch, live?: readonly string[]) => Promise<void>
  recordFeatureInteraction: (id: FeatureInteractionId) => Promise<PersistedUIState>
  onStateChanged: (callback: (ui: PersistedUIState) => void) => () => void
  onOpenSettings: (callback: () => void) => () => void
  consumePendingOpenSettings: () => Promise<boolean>
  openInMainWindow?: (request: OpenInMainWindowRequest) => Promise<{ ok: boolean }>
  onOpenMainView?: (callback: (request: OpenInMainWindowRequest) => void) => () => void
  consumePendingOpenMainView?: () => Promise<OpenInMainWindowRequest | null>
  /** Main confirmed Quit Completely; consume the request before acting. */
  onQuitAndStopAllSessions: (callback: () => void) => () => void
  /** False when empty, true for local ownership, or the backend that was confirmed. */
  consumePendingQuitAndStopAllSessions: () => Promise<boolean | { backendIncarnation: string }>
  stopDaemonSessionsForQuit?: (
    backendIncarnation: string
  ) => ReturnType<PtyManagementApi['killAll']>
  stopPtyForQuit?: (backendIncarnation: string, id: string) => Promise<void | false>
  /** Tells main every session stopped; false when main still lists one and stays open. The web client never gets a request. */
  quitAfterStoppingAllSessions?: (backendIncarnation?: string) => Promise<boolean>
  onOpenSkillShare: (callback: (shareId: string) => void) => () => void
  consumePendingSkillShare: () => Promise<string | null>
  /** Raw `orca://plugins/...` link; the renderer validates it. */
  onOpenPluginInstallLink: (callback: (link: string) => void) => () => void
  consumePendingPluginInstallLink: () => Promise<string | null>
  /** OS "Open With" Markdown/CSV/TSV documents; the local IPC name is retained. */
  onOpenMarkdownFiles: (callback: (documents: MarkdownDocument[]) => void) => () => void
  consumePendingMarkdownFileOpens: () => Promise<MarkdownDocument[]>
  /** A folder macOS handed to Orca; main holds it until the window asks. */
  onOpenedFolderPending: (callback: () => void) => () => void
  consumePendingOpenedFolder: () => Promise<string | null>
  onOpenSetupGuide: (callback: () => void) => () => void
  onOpenFeatureTour: (callback: () => void) => () => void
  onOpenCrashReport: (callback: () => void) => () => void
  onToggleLeftSidebar: (callback: () => void) => () => void
  /** `preferBrowserAddressBar` is set when the shortcut also matches `browser.focusAddressBar`. */
  onToggleRightSidebar: (
    callback: (options?: { preferBrowserAddressBar?: boolean }) => void
  ) => () => void
  /** `openOnly` comes from the View menu item, which opens but never closes the palette. */
  onToggleWorktreePalette: (callback: (options?: { openOnly?: boolean }) => void) => () => void
  onToggleFloatingTerminal: (callback: () => void) => () => void
  /** A shortcut press main handled, so the page got no keydown for it. */
  onWindowShortcutConsumed: (callback: () => void) => () => void
  onTerminalShortcutCaptured: (
    callback: (data: { actionId: KeybindingActionId }) => void
  ) => () => void
  onToggleQuickOpen: (callback: () => void) => () => void
  onToggleQuickCommandsMenu: (callback: () => void) => () => void
  onOpenNewWorkspace: (callback: (startInChat: boolean) => void) => () => void
  onOpenWorkspaceBoard: (callback: () => void) => () => void
  onOpenTasks: (callback: () => void) => () => void
  onToggleAgentDashboard: (callback: () => void) => () => void
  onJumpToWorktreeIndex: (callback: (index: number) => void) => () => void
  onJumpToTabIndex: (callback: (index: number) => void) => () => void
  onWorktreeHistoryNavigate: (callback: (direction: 'back' | 'forward') => void) => () => void
  onRequestTabCreate: (callback: (data: BrowserTabCreateRequest) => void) => () => void
  replyTabCreate: (reply: { requestId: string; browserPageId?: string; error?: string }) => void
  /** Tells main this window can take browser tab requests: listening, with its workspaces restored. */
  browserTabRequestsReady: () => void
  /** Main asks whether a paired environment owns a workspace before running that host's CLI command. */
  onRequestRemoteCliBrowserScope: (
    callback: (data: RemoteCliBrowserScopeQuery) => void
  ) => () => void
  replyRemoteCliBrowserScope: (reply: RemoteCliBrowserScopeReply) => void
  onRequestTabSetProfile: (
    callback: (data: {
      requestId: string
      browserPageId: string
      profileId: string
      sessionPartition?: string
    }) => void
  ) => () => void
  replyTabSetProfile: (reply: { requestId: string; error?: string }) => void
  onRequestTabClose: (
    callback: (data: {
      requestId: string
      tabId: string | null
      worktreeId?: string
      allowClientHosted?: boolean
    }) => void
  ) => () => void
  replyTabClose: (reply: {
    requestId: string
    error?: string
    code?: 'browser_tab_not_found'
  }) => void
  onBrowserPageTabShortcut: (callback: (input: BrowserPageTabShortcut) => void) => () => void
  onToggleProjectsCollapse: (callback: () => void) => () => void
  onFocusBrowserAddressBar: (callback: (target: BrowserPageCommandTarget) => void) => () => void
  onShowBrowserHistory: (callback: (target: BrowserPageCommandTarget) => void) => () => void
  onFindInBrowserPage: (source: BrowserFindSource, callback: () => void) => () => void
  onReloadBrowserPage: (callback: (target: BrowserPageCommandTarget) => void) => () => void
  onBrowserHistoryNavigate: (
    callback: (command: BrowserHistoryNavigateCommand) => void
  ) => () => void
  onBrowserPagePointerDown: (callback: (target: BrowserPageCommandTarget) => void) => () => void
  onZoomBrowserPage: (callback: (command: BrowserPageZoomCommand) => void) => () => void
  onScrollBrowserPage?: (
    callback: (event: { browserPageId: string; deltaX: number; deltaY: number }) => void
  ) => () => void
  onHardReloadBrowserPage: (callback: (target: BrowserPageCommandTarget) => void) => () => void
  onCloseActiveTab: (callback: (payload?: CloseActiveTabPayload) => void) => () => void
  onSelectFloatingIndex: (callback: (payload: { index: number }) => void) => () => void
  onSwitchRecentTab: (callback: () => void) => () => void
  onCtrlTabKeyDown: (callback: (data: { shiftKey: boolean }) => void) => () => void
  onCtrlTabKeyUp: (callback: () => void) => () => void
  onToggleStatusBar: (callback: () => void) => () => void
  onMoveActiveTabToNewWindow: (callback: () => void) => () => void
  onDictationKeyDown: (callback: () => void) => () => void
  onExportPdfRequested: (callback: () => void) => () => void
  onAppMenuPaste: (callback: () => void) => () => void
  onAppMenuSelectionAction: (callback: (action: AppMenuSelectionAction) => void) => () => void
  onEditableContextPaste: (callback: (data: { plainTextOnly: boolean }) => void) => () => void
  onActivateWorktree: (callback: (data: UiActivateWorktreePayload) => void) => () => void
  onCreateTerminal: (
    callback: (data: {
      requestId?: string
      worktreeId: string
      command?: string
      cwd?: string
      env?: Record<string, string>
      launchConfig?: SleepingAgentLaunchConfig
      resumeProviderSession?: AgentProviderSessionMetadata
      launchToken?: string
      launchAgent?: TuiAgent
      viewMode?: 'terminal' | 'chat'
      targetGroupId?: string
      afterTabId?: string
      shellOverride?: string
      title?: string
      ptyId?: string
      activate?: boolean
      focus?: boolean
      presentation?: RuntimeTerminalPresentation
      surfaceOwner?: false
      agentLaunchViewer?: AgentLaunchTabViewerRule
      tabId?: string
      leafId?: string
      splitFromLeafId?: string
      splitDirection?: 'horizontal' | 'vertical'
      equalizeSplit?: boolean
      splitTelemetrySource?: TerminalPaneSplitSource
    }) => void
  ) => () => void
  onRequestTerminalCreate: (
    callback: (data: RuntimeTerminalCreateRequestPayload) => void
  ) => () => void
  onRequestTerminalTabMount: (
    callback: (data: { worktreeId: string; tabId?: string; ptyId?: string }) => void
  ) => () => void
  replyTerminalCreate: (reply: TerminalTabCreateReply) => void
  onPublishAgentLaunchTab: (callback: (data: AgentLaunchTabPublishRequest) => void) => () => void
  replyAgentLaunchTabPublish: (reply: AgentLaunchTabPublishReply) => void
  onAgentLaunchPaneVerdict: (callback: (data: AgentLaunchPaneVerdictEvent) => void) => () => void
  onLaunchRecipe: (callback: (data: PaneLaunchRecipe) => void) => () => void
  onRevealTerminalPane: (callback: (data: TerminalPaneRevealRequest) => void) => () => void
  replyTerminalPaneReveal: (reply: TerminalPaneRevealReply) => void
  onApplyAgentPaneActivity: (callback: (data: AgentPaneActivityRequest) => void) => () => void
  replyAgentPaneActivity: (reply: AgentPaneActivityReply) => void
  onSplitTerminal: (callback: (data: RendererTerminalSplitRequest) => void) => () => void
  onTerminalSplitEqualized?: (callback: () => void) => () => void
  onRenameTerminal: (
    callback: (data: { tabId: string; title: string | null; recordInteraction?: false }) => void
  ) => () => void
  onSetPaneTitle?: (
    callback: (data: { tabId: string; leafId: string; title: string | null }) => void
  ) => () => void
  onDismissWorkspaceOverlays?: (callback: () => void) => () => void
  onFocusTerminal: (
    callback: (data: {
      tabId: string
      worktreeId: string
      leafId?: string | null
      ackPaneKeyOnSuccess?: string
      flashFocusedPane?: boolean
      scrollToBottomIfOutputSinceLastView?: boolean
    }) => void
  ) => () => void
  onFocusEditorTab: (
    callback: (data: {
      tabId: string
      worktreeId: string
      paneKey?: string
      /** A notification click authorizes revealing the tab. */
      userInitiated?: boolean
      /** The host selects a chat in its own worktree without showing that worktree. */
      inPlace?: boolean
      /** This group member's chat opens as its room, even when it has a tab. */
      roomMemberSessionId?: string
    }) => void
  ) => () => void
  onCloseSessionTab: (callback: (data: { tabId: string; worktreeId: string }) => void) => () => void
  onSessionTabCloseRequest: (callback: (request: SessionTabCloseRequest) => void) => () => void
  respondSessionTabClose: (response: SessionTabCloseResponse) => void
  onMoveSessionTab: (
    callback: (data: { worktreeId: string } & RuntimeMobileSessionTabMove) => void
  ) => () => void
  onTerminalPaneMoveToNewTabRequest?: (
    callback: (request: TerminalPaneMoveToNewTabRequest) => void
  ) => () => void
  replyTerminalPaneMoveToNewTab?: (reply: TerminalPaneMoveToNewTabReply) => void
  onOpenFileFromMobile: (
    callback: (data: {
      worktreeId: string
      filePath: string
      relativePath: string
      runtimeEnvironmentId?: string | null
      navigation?: RuntimeNavigationTarget
      position?: RuntimeFileOpenPosition
    }) => void
  ) => () => void
  onRevealEditorTabFromRuntime: (callback: (data: RuntimeEditorTabReveal) => void) => () => void
  onOpenDiffFromMobile: (
    callback: (data: {
      worktreeId: string
      filePath: string
      relativePath: string
      staged: boolean
      oldPath?: string
      runtimeEnvironmentId?: string | null
      navigation?: RuntimeNavigationTarget
    }) => void
  ) => () => void
  onCloseTerminal: (callback: (target: TerminalSurfaceCloseNotice) => void) => () => void
  onTerminalTabCloseRequest: (callback: (request: TerminalTabCloseRequest) => void) => () => void
  respondTerminalTabClose: (response: TerminalTabCloseResponse) => void
  /** Follow main's workspace sleep even when another client requested it. */
  onWorkspaceSleep: (callback: (notice: WorkspaceSleepNotice) => void) => () => void
  onProjectMovePause?: (callback: (request: ProjectMovePauseMessage) => void) => () => void
  respondProjectMovePause?: (response: ProjectMovePauseResponse) => void
  onTerminalZoom: (callback: (direction: 'in' | 'out' | 'reset') => void) => () => void
  onSystemResumed: (callback: () => void) => () => void
} & SleepingMailUiApi &
  WslMoveTypingLockUiApi
