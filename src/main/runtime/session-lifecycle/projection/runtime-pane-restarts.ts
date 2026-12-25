import { AntigravityRunningPaneMoves } from './antigravity-running-pane-account-move'
import type {
  AntigravityHostSwitch,
  AntigravityUnheldTerminalsMove
} from './antigravity-running-pane-move-types'
import { ClaudeAccountSwitchNotices } from './claude-account-switch-window-notice'
import { ClaudeRunningPaneMoves } from './claude-running-pane-account-move'
import { McpStaleTerminals } from './mcp-stale-terminal-restart'
import { readAgentPaneForeground } from './agent-pane-foreground-read'
import type { AgentPaneRestarts, RunningAgentPanes } from './running-agent-panes'
import type { ClaudeHostSelectionChange } from '#shared/agent-accounts/claude/claude-pane-account-folder'
import type {
  ClaudeAccountSelectionChange,
  ClaudeHostRunningSessionsMove
} from '#shared/agent-accounts/managed-account-types'
import { HEADLESS_RUNTIME_WINDOW_ID } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import type { PaneRestartWorker } from '../../terminal/lifecycle/pane-restart-worker'
import { PaneRestartAdmission } from './pane-restart-admission'
import { PaneRestartCommands } from './pane-restart-commands'
import { RestartedPaneRows } from './restarted-pane-rows'
import type { PtyHistorySeed } from '../../../providers/pty/provider-contract'
import { observeWithheldRestartContinue } from '../../orchestration/workers/turn-stops/unconfirmed-worker-start'
import type { WorktreeSleepResumeRecorder } from '../../terminal/stop/worktree-sleep-resume-records'
import type { AutomaticSwitchTerminalPane } from '../../../providers/accounts/automatic-switch-adapter'
import { WorkspaceAgentSessionResume } from './resume-agent-session-in-workspace'
import { OrcaRuntimeWithMobileSessionTabActivation } from './mobile-session-tab-activation'
import { PaneMoveResumeRecords } from './pane-move-resume-record'
import type { OrcaRuntimeWithCreateRuntimeOwnedMobileSessionTerminal as OwnedMobileTerminalCreate } from '../../terminal/launch/mobile-terminal-owned-create'

/** Restarts agents in the terminals they run in, so each picks up a new account or MCP server list. */
export abstract class RuntimePaneRestarts extends OrcaRuntimeWithMobileSessionTabActivation {
  abstract composerHoldsUnsentText(ptyId: string): boolean
  abstract readUnsentText(ptyId: string): Promise<boolean | null>
  abstract capturePaneRestartWorker(pane: AutomaticSwitchTerminalPane): PaneRestartWorker
  abstract restartAgentPaneInPlace(
    ...args: Parameters<AgentPaneRestarts['restart']>
  ): ReturnType<AgentPaneRestarts['restart']>
  protected abstract createRuntimeOwnedMobileSessionTerminal(
    ...args: Parameters<OwnedMobileTerminalCreate['createRuntimeOwnedMobileSessionTerminal']>
  ): ReturnType<OwnedMobileTerminalCreate['createRuntimeOwnedMobileSessionTerminal']>

  private readonly workspaceAgentSessionResume = new WorkspaceAgentSessionResume({
    claims: this.agentSessionResumeClaims,
    resolveLaunchScope: (selector) =>
      this.resolveTerminalWorkspaceLaunchScope(selector, undefined, { wslUserAct: true }),
    isLiveInAnotherPane: (session, paneKey) =>
      this.providerSessionHolders.isLiveInAnotherPane(session, paneKey),
    getSession: (worktreeId) => this.getWorkspaceSessionForWorktree(worktreeId),
    isPaneOwnedRecord: (record) => this.paneOwnedResume.ownsRecord(record),
    resolveResumeCommand: (workspace, record) =>
      this.resolveMobileSessionResumeCommand(workspace, record),
    claimSleepRecord: (worktreeId, record) =>
      this.paneOwnedResume.claimSleepRecord(worktreeId, record),
    createTerminal: (worktreeId, launch) => {
      // Seed saved tabs before create publishes onto the workspace snapshot.
      this.hydrateHeadlessMobileSessionTabsFromWorkspaceSession(worktreeId)
      return this.createRuntimeOwnedMobileSessionTerminal(worktreeId, false, undefined, launch)
    }
  })

  protected readonly paneMoveResumeRecords = new PaneMoveResumeRecords({
    getSessionHostId: (worktreeId) => this.getWorkspaceSessionHostIdForWorktree(worktreeId),
    inResumeRecordOrder: (write) => this.inResumeRecordOrder(write),
    commitSessionEdit: (hostId, edit) => this.commitWorkspaceSessionEdit(hostId, edit)
  })

  protected readonly paneRestartCommands = new PaneRestartCommands({
    getStore: () => this.store,
    resolveLaunchScope: (...scope) => this.resolveTerminalWorkspaceLaunchScope(...scope),
    resolveResumeCommand: (...resume) => this.resolveMobileSessionResumeCommand(...resume),
    resolveFreshCommand: (workspace, agent) =>
      this.resolveMobileSessionTerminalCommand(workspace, { agent }),
    resolveLaunchRuntime: (workspace, agent) => this.resolveAgentLaunchRuntime(workspace, agent)
  })

  protected readonly paneRestartAdmission = new PaneRestartAdmission({
    terminals: {
      get: (ptyId) => this.ptysById.get(ptyId),
      paneOf: (pty) => this.paneOfPty(pty)
    },
    viewSubscribers: this.terminalViewSubscribers,
    resumeClaims: this.agentSessionResumeClaims,
    sessionHolders: this.providerSessionHolders,
    commands: this.paneRestartCommands,
    getStore: () => this.store,
    getPtyController: () => this.ptyController,
    getWorkspaceSession: (worktreeId) => this.getWorkspaceSessionForWorktree(worktreeId)
  })

  protected readonly restartedPaneRows = new RestartedPaneRows({
    snapshots: this.mobileSessionTabsByWorktree,
    storeSnapshot: (worktreeId, snapshot) => this.storeMobileSessionSnapshot(worktreeId, snapshot),
    scheduleTabsChanged: (worktreeId) => this.sessionTabsPublication.schedule(worktreeId),
    storedBindingOf: (pane) => this.storedPaneBinding(pane),
    persistResumeRecord: (...record) => this.sleepResumeRecords.persist(...record)
  })

  private readonly runningAgentPanes: RunningAgentPanes = {
    ptys: this.ptysById,
    paneKeyOf: (pty) => this.paneOfPty(pty).paneKey,
    statusRowsOf: (paneKey) => this.getAgentStatusRowsForPane(paneKey),
    savedSessionOf: (pty, paneKey) =>
      this.getWorkspaceSessionForWorktree(pty.worktreeId)?.sleepingAgentSessionsByPaneKey?.[
        paneKey
      ],
    isAgentTeamsLead: (ptyId) => {
      const handle = this.handleByPtyId.get(ptyId)
      return handle !== undefined && this.claudeAgentTeams.holdsHandle(handle)
    },
    foregroundName: (ptyId) => this.ptyController?.getForegroundProcess(ptyId).catch(() => null),
    readForeground: (ptyId, agent) => readAgentPaneForeground(this.ptyController, ptyId, agent)
  }

  private readonly agentPaneRestarts: AgentPaneRestarts = {
    refusalBeforeStop: (pty) => this.paneRestartAdmission.refusalBeforeStop(pty),
    restart: (...args) => this.restartAgentPaneInPlace(...args),
    readUnsentText: (ptyId) => this.readUnsentText(ptyId),
    composerHoldsUnsentText: (ptyId) => this.composerHoldsUnsentText(ptyId)
  }

  protected readonly claudePaneMoves = new ClaudeRunningPaneMoves(
    this.runningAgentPanes,
    this.agentPaneRestarts,
    {
      getSettings: () => this.store?.getSettings(),
      getAccounts: () => this.accounts.getClaudeAccountsSnapshot(),
      tellWindowPaneHeld: (ptyId, worktreeId) =>
        this.notifier?.agentHeldForUnsentText?.(ptyId, { agent: 'claude', worktreeId })
    }
  )

  private readonly claudeSwitchNotices = new ClaudeAccountSwitchNotices(this.claudePaneMoves, {
    getSettings: () => this.store?.getSettings(),
    getAccountsWithFolders: () => this.accounts.getClaudeAccountsSnapshot('folders'),
    hasNoWindow: () => this.authoritativeWindowId === HEADLESS_RUNTIME_WINDOW_ID,
    getNotifier: () => this.notifier,
    readUnsentText: (ptyId) => this.readUnsentText(ptyId),
    runsClaude: (ptyId) => this.getPaneTerminalAgent(ptyId) === 'claude'
  })

  protected readonly antigravityPaneMoves = new AntigravityRunningPaneMoves(
    this.runningAgentPanes,
    this.agentPaneRestarts,
    {
      getSettings: () => this.store?.getSettings(),
      hasNoWindow: () => this.authoritativeWindowId === HEADLESS_RUNTIME_WINDOW_ID,
      tellWindow: (change) => this.notifier?.accountSelectedElsewhere?.('antigravity', change),
      mayRestartWorker: (pane) => this.capturePaneRestartWorker(pane).eligible()
    }
  )

  readonly mcpStaleTerminals = new McpStaleTerminals(
    this.runningAgentPanes,
    this.agentPaneRestarts,
    {
      getSettings: () => this.store?.getSettings(),
      readClaudeAccounts: () => this.accounts.readClaudeAccountsAsync(),
      claudeRestartNoteOf: (pty) => this.claudePaneMoves.restartNoteOf(pty),
      wslDistroOf: (ptyId) => this.wslDistroByPtyId.get(ptyId)
    }
  )

  resumeAgentSessionInWorkspace(
    ...args: Parameters<WorkspaceAgentSessionResume['resume']>
  ): ReturnType<WorkspaceAgentSessionResume['resume']> {
    return this.workspaceAgentSessionResume.resume(...args)
  }

  protected abstract captureAgentRestartHistorySeed(
    ptyId: string
  ): Promise<{ busy: true } | { busy: false; historySeed?: PtyHistorySeed }>

  protected restartHistory(ptyId: string, manual: boolean) {
    if (!manual) {
      return this.captureAgentRestartHistorySeed(ptyId)
    }
    return Promise.resolve()
      .then(() => this.captureAgentRestartHistorySeed(ptyId))
      .catch(() => ({ busy: true as const }))
  }

  manualPaneRestartRefusal(
    ...pane: Parameters<PaneRestartAdmission['manualRefusal']>
  ): Promise<string | null> {
    return this.paneRestartAdmission.manualRefusal(...pane)
  }

  ptyStillLive(ptyId: string, incarnation: string | null | undefined) {
    const old = this.ptysById.get(ptyId)
    return !!old?.connected && old.incarnationId === incarnation
  }

  reportMoveContinuation(dispatchId: string, submitted: boolean) {
    const db = this.getExistingOrchestrationDb()
    if (db) {
      const detail = submitted
        ? 'Enter was sent, but no turn was observed.'
        : 'Orca could not submit the continuation.'
      observeWithheldRestartContinue(
        db,
        dispatchId,
        { evidence: { continuePrompt: true, lines: [detail] } },
        this.workerTurnStopReportDeps
      )
    }
  }

  protected abstract readonly sleepResumeRecords: WorktreeSleepResumeRecorder

  abstract inResumeRecordOrder<T>(write: () => Promise<T>): Promise<T>

  moveRunningClaudePanes(
    change: ClaudeHostSelectionChange,
    heldPtyIds?: ReadonlySet<string>
  ): Promise<ClaudeHostRunningSessionsMove | undefined> {
    return this.claudePaneMoves.move(change, heldPtyIds)
  }

  protected onClaudeAccountSelected(
    change: ClaudeAccountSelectionChange
  ): Promise<ClaudeHostRunningSessionsMove | undefined> {
    return this.claudeSwitchNotices.onAccountSelected(change)
  }

  onAntigravityAccountSwitched(
    change: AntigravityHostSwitch
  ): ReturnType<AntigravityRunningPaneMoves['move']> {
    return this.antigravityPaneMoves.move(change)
  }

  moveUnheldAntigravityTerminals(
    move: AntigravityUnheldTerminalsMove
  ): Promise<ClaudeHostRunningSessionsMove | undefined> {
    return this.antigravityPaneMoves.moveUnheld(move)
  }

  answerAntigravityAsk(accountId: string): Promise<ClaudeHostRunningSessionsMove | undefined> {
    return this.antigravityPaneMoves.answerAsk(accountId)
  }

  noteAntigravityTerminalLaunched(
    ptyId: string,
    account: string,
    conversationId: string | null = null
  ): void {
    this.antigravityPaneMoves.noteLaunched(ptyId, account, conversationId)
  }
}
