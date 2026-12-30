import type { PipelineGateRequest } from '#shared/pipelines/pipeline-gate-request'
import type { RuntimeClientEvent } from '#shared/remote-runtime/session-graph/runtime-client-events'
import type { SessionTabCloseConsent } from '#shared/workspace-layout/client-views/session-tab-close'
import type { EmulatorTabSplit } from '../../../../shared/emulator/emulator-tab-contracts'
import type { AgentHookNotice } from '../../../../shared/agent-hook-listener/configuration/agent-hook-notice'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { EmulatorSessionInfo } from '../../../emulator/emulator-types'
import type { StartupDraftNotPastedEvent } from '../../../../shared/agent-launch/contracts/startup-draft-not-pasted'
import type { SleepingMailChange } from '../../../../shared/workspace/lifecycle/sleeping-mail-change'
import type { BotChangeScope } from '../../../../shared/bots/core/bot-change-scope'
import type { WorkspaceMetadataSet } from '../../../../shared/worktree/metadata/workspace-metadata-set'
import type { WorkspaceCleanupRunFinishedEvent } from '../../../../shared/workspace-cleanup/workspace-cleanup-run'
import type {
  RuntimeEditorTabReveal,
  RuntimeFileOpenPosition
} from '../../../../shared/file-access/runtime-editor-file-open'
import type { ClaudeAccountSelectionChange } from '../../../../shared/agent-accounts/managed-account-types'
import type { AgentHeldForUnsentTextEvent } from '../../../../shared/agent-accounts/usage-limited-switch'
import type { AntigravityAccountSelectionChange } from '../../../../shared/agent-accounts/antigravity/antigravity-account-types'
import type { AgentLaunchPaneVerdictEvent } from '../../../../shared/agent-launch/contracts/agent-launch-pane-verdict'
import type { SleepingAgentLaunchConfig } from '../../../../shared/agent-session/lifecycle/agent-session-resume'
import type { PaneLaunchRecipe } from '../../../../shared/terminal/pty/lifecycle/terminal-attachment-launch-result'
import type {
  AgentLaunchTabPublished,
  AgentLaunchTabViewerRule,
  AgentLaunchTabPublishRequest
} from '../../../../shared/agent-launch/contracts/agent-launch-tab-publication'
import type { TerminalPaneSplitSource } from '../../../../shared/feature-education/feature-education-telemetry'
import type { RendererTerminalSplitRequest } from '../../../../shared/workspace-layout/terminal-topology/renderer-terminal-split-request'
import type { TerminalRevealIdentity } from '../../../../shared/workspace-layout/terminal-surfaces/terminal-reveal-identity'
import type { TerminalPaneRevealTarget } from '../../../../shared/workspace-layout/terminal-surfaces/terminal-pane-reveal'
import type {
  TerminalLeafMoveResult,
  TerminalPaneMoveToNewTabRequest
} from '../../../../shared/workspace-layout/terminal-topology/terminal-leaf-move'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import type { WorkspaceSleepNotice } from '../../../../shared/workspace/lifecycle/workspace-sleep'
import type { RuntimeNavigationTarget } from '../../../../shared/remote-runtime/session-graph/runtime-navigation'
import type { ClientHostedBrowserRowsEvent } from '../../../../shared/browser/client-hosting/client-hosted-browser-rows'
import type {
  WorktreeBaseStatusEvent,
  WorktreeRemoteBranchConflictEvent
} from '../../../../shared/worktree/base-refs/base-ref-drift-types'
import type { CreateWorktreeResult } from '../../../../shared/worktree/create-types'
import type { WorktreeStartupLaunch } from '../../../../shared/worktree/creation/launch-types'
import type {
  RuntimeMobileSessionTabMove,
  RuntimeTerminalDriverState
} from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { RuntimeTerminalPresentation } from '../../../../shared/terminal/runtime/runtime-terminal-contracts'
import type {
  AgentListPublication,
  AgentPaneActivityChange
} from '../../../../shared/agent-status/presentation/agent-list-status'

export type ActivateWorktreeContext = {
  hostId?: ExecutionHostId
  allowRuntimeEnvironment?: true
  fromCreate?: true
  creatorWindowKey?: string
}

export type FocusEditorTabOptions =
  | { userInitiated: true; roomMemberSessionId?: string }
  | { inPlace: true }
export type RuntimeNotifier = {
  pipelineTrustRequested(
    event: Extract<RuntimeClientEvent, { type: 'pipelineTrustRequested' }>
  ): void
  pipelineGateRequested(event: PipelineGateRequest): void
  /** CLI hooks a launch in this terminal set up, for the window showing it. */
  agentHookNotice(ptyId: string, notice: AgentHookNotice): void
  automationsChanged(payload: {
    selector?: { kind: 'self' } | { kind: 'ssh'; targetId: string } | { kind: 'orphan' }
    reason?: 'definition' | 'run' | 'usage'
  }): void
  worktreesChanged(
    repoId: string,
    renamed?: { oldWorktreeId: string; newWorktreeId: string },
    // Why: false for metadata-only changes (sort order) that leave Git scan results valid.
    options?: { invalidateGitScans?: boolean }
  ): void
  workspaceMetadataSet(set: WorkspaceMetadataSet): void
  worktreeBaseStatus(event: WorktreeBaseStatusEvent): void
  worktreeRemoteBranchConflict(event: WorktreeRemoteBranchConflictEvent): void
  reposChanged(): void
  browserProfilesChanged(): void
  /** A bot, its automations or its Activity's work changed; debounced by the runtime. */
  botsChanged(scope: BotChangeScope): void
  orchestrationSessionWorkersChanged(sessionId: string): void
  peerMailReturned(): void
  mcpServersChanged(): void
  workspaceCleanupRunFinished(run: WorkspaceCleanupRunFinishedEvent['run']): void
  codexHistorySizeChanged(): void
  activateWorktree(
    repoId: string,
    worktreeId: string,
    setup?: CreateWorktreeResult['setup'],
    startup?: WorktreeStartupLaunch,
    defaultTabs?: CreateWorktreeResult['defaultTabs'],
    providesInitialSurface?: boolean,
    context?: ActivateWorktreeContext
  ): boolean | void
  createTerminal(
    worktreeId: string,
    opts: {
      command?: string
      cwd?: string
      env?: Record<string, string>
      title?: string
      presentation?: RuntimeTerminalPresentation
    }
  ): void
  revealTerminalSession(
    worktreeId: string,
    opts: {
      ptyId: string
      title?: string | null
      cwd?: string
      launchConfig?: SleepingAgentLaunchConfig
      launchToken?: string
      launchAgent?: TuiAgent
      viewMode?: 'terminal' | 'chat'
      targetGroupId?: string
      afterTabId?: string
      shellOverride?: string
      activate?: boolean
      presentation?: RuntimeTerminalPresentation
      surfaceOwner?: false
      agentLaunchViewer?: AgentLaunchTabViewerRule
      tabId?: string
      leafId?: string
      splitFromLeafId?: string
      splitDirection?: 'horizontal' | 'vertical'
      equalizeSplit?: boolean
      splitTelemetrySource?: TerminalPaneSplitSource
      focus?: boolean
      expectedProcessIdentity?: {
        terminalHandle: string
        incarnationId: string
      }
    }
  ):
    | Promise<{ tabId: string; title?: string | null; identity?: TerminalRevealIdentity }>
    | { tabId: string; title?: string | null; identity?: TerminalRevealIdentity }
    | void
  /** Shows an agent launch's tab before its process exists; the pane attaches when it does. */
  publishAgentLaunchTab(
    request: Omit<AgentLaunchTabPublishRequest, 'requestId'>
  ): Promise<AgentLaunchTabPublished>
  /** A launch pane's fate, for the window to keep on its tab or act on. */
  agentLaunchPaneVerdict(event: AgentLaunchPaneVerdictEvent): void
  /** A draft main was to paste into a window tab's agent never landed: the window says so. */
  startupDraftNotPasted(event: StartupDraftNotPastedEvent): void
  /** A launch's recipe when no reveal carried it, so resume can replay it. */
  rememberLaunchRecipe(recipe: PaneLaunchRecipe, worktreeId: string): void
  /** A terminal worker's restart resume now waits on a person beside the cut chats. */
  restartOffersChanged(): void
  resolveLegacyWorkerTerminalRecovery(
    paneKey: string,
    resolution: 'adopted' | 'exited' | 'rolled_back',
    ptyId?: string
  ): void
  /** The fence lives in the workspace session, which a live renderer only re-reads at startup. */
  splitTerminal(
    tabId: string,
    paneRuntimeId: number,
    opts: Omit<RendererTerminalSplitRequest, 'tabId' | 'paneRuntimeId'> & { worktreeId: string }
  ): void
  terminalSplitEqualized(worktreeId: string, tabId: string): void
  /** `recordInteraction: false` marks a title the host applied, not one the user typed. Tab acts
   *  name their tab's workspace, which the window guard reads (window-relay-guard.ts). */
  renameTerminal(
    tabId: string,
    title: string | null,
    worktreeId: string,
    options?: { recordInteraction: false }
  ): void
  /** False when the window could not be reached. */
  setPaneTitle(tabId: string, leafId: string, title: string | null, worktreeId: string): boolean
  focusTerminal(tabId: string, worktreeId: string, leafId?: string | null): boolean | void
  /** Raises the window onto a pane it shows; resolves false when the window does not know the worktree. */
  revealTerminalPane(target: TerminalPaneRevealTarget): Promise<boolean>
  /** `userInitiated` lets a chat tab move the window to another worktree; `inPlace` selects it in its own
   *  worktree without showing that worktree. */
  focusEditorTab(tabId: string, worktreeId: string, options?: FocusEditorTabOptions): void
  closeSessionTab(
    tabId: string,
    worktreeId: string,
    options?: SessionTabCloseConsent
  ): void | Promise<void>
  moveSessionTab(worktreeId: string, move: RuntimeMobileSessionTabMove): void
  /** The window moves a client's pane to a new tab, since it owns the layout; rejects when it cannot answer. */
  movePaneToNewTab(
    move: Omit<TerminalPaneMoveToNewTabRequest, 'requestId'>
  ): Promise<TerminalLeafMoveResult>
  /** Host window only: host/all move it; caller/clients open without moving it. Paired clients never navigate (all means host). */
  openFile(
    worktreeId: string,
    filePath: string,
    relativePath: string,
    runtimeEnvironmentId?: string | null,
    navigation?: RuntimeNavigationTarget,
    position?: RuntimeFileOpenPosition
  ): void
  /** Shows a tab main already wrote for a file it opened. */
  revealEditorTab(reveal: RuntimeEditorTabReveal): void
  openDiff(
    worktreeId: string,
    filePath: string,
    relativePath: string,
    staged: boolean,
    runtimeEnvironmentId?: string | null,
    navigation?: RuntimeNavigationTarget,
    oldPath?: string
  ): void
  /** Closes the whole tab. */
  closeTerminal(tabId: string, worktreeId: string): void
  /** Drops one split pane main already closed; never closes its tab. */
  closeTerminalPane(tabId: string, leafId: string, worktreeId: string, equalize?: boolean): void
  closeTerminalTab(
    tabId: string,
    worktreeId: string,
    options?: { localPtyTeardownOwnedExternally?: boolean; force?: boolean }
  ): Promise<void>
  /** A sleep main runs, for the window to follow. */
  workspaceSleepChanged(notice: WorkspaceSleepNotice): void
  // Only the host renderer owns slept-agent wake records; phones request navigation-free wake through this.
  /** False when the window could not take it (reloading, gone); the next send is then the whole set. */
  sleepingMailChanged(change: SleepingMailChange): boolean | void
  resumeSleepingAgents(
    worktreeId: string,
    paneKey?: string,
    prepareOnly?: boolean,
    launchToken?: string
  ): void | Promise<boolean>
  /** The window applies a client's Agents-list change with its own actions and answers with the verdicts it leaves. */
  applyAgentPaneActivity(change: AgentPaneActivityChange): Promise<AgentListPublication>
  terminalFitOverrideChanged(
    ptyId: string,
    mode: 'mobile-fit' | 'remote-desktop-fit' | 'desktop-fit',
    cols: number,
    rows: number
  ): void
  // Publish driver/clientId so the lock banner distinguishes mobile actors; boolean lock state loses identity.
  terminalDriverChanged(ptyId: string, driver: RuntimeTerminalDriverState): void
  nativeChatLaunchDraftResolved(
    tabId: string,
    resolution: { text: string; createdAt: number },
    worktreeId: string
  ): void
  browserDriverChanged(browserPageId: string, driver: RuntimeTerminalDriverState): void
  browserRemoteViewersChanged(browserPageId: string, hasRemoteViewers: boolean): void
  clientHostedBrowserRowsChanged(event: ClientHostedBrowserRowsEvent): void
  emulatorAutoAttach(
    worktreeId: string,
    info: EmulatorSessionInfo,
    openTab?: boolean,
    split?: EmulatorTabSplit
  ): boolean | void
  emulatorPaneFocus(worktreeId: string): boolean | void
  emulatorSessionEnded(
    worktreeId: string,
    deviceUdid: string,
    deviceStopped: boolean
  ): boolean | void
  /** An account switch left this terminal's agent where it was, to keep the text in its prompt. */
  agentHeldForUnsentText(ptyId: string, event: AgentHeldForUnsentTextEvent): void
  /** The CLI, a phone or another client switched an agent's account on this host. */
  accountSelectedElsewhere<A extends keyof AccountSelectedElsewhere>(
    agent: A,
    change: AccountSelectedElsewhere[A]
  ): void
}

type AccountSelectedElsewhere = {
  claude: ClaudeAccountSelectionChange
  antigravity: AntigravityAccountSelectionChange
}
