import { OrcaRuntimeWithRestartAgentPaneInPlace } from './restart-agent-pane-in-place'
import { AntigravityRunningPaneMoves } from './antigravity-running-pane-account-move'
import type {
  AntigravityHostSwitch,
  AntigravityUnheldTerminalsMove
} from './antigravity-running-pane-move-types'
import { ClaudeAccountSwitchNotices } from './claude-account-switch-window-notice'
import { ClaudeRunningPaneMoves } from './claude-running-pane-account-move'
import { ClaudeSessionAccountMoves } from './claude-session-account-move'
import { McpStaleTerminals } from './mcp-stale-terminal-restart'
import { readAgentPaneForeground, readPaneFront } from './agent-pane-foreground-read'
import type { AgentPaneRestarts, RunningAgentPanes } from './running-agent-panes'
import type { ClaudeHostSelectionChange } from '../../../../shared/agent-accounts/claude/claude-pane-account-folder'
import type {
  ClaudeAccountSelectionChange,
  ClaudeHostRunningSessionsMove
} from '../../../../shared/agent-accounts/managed-account-types'
import { HEADLESS_RUNTIME_WINDOW_ID } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'

/** Restarts agents in the terminals they run in, so each picks up a new account or MCP server list. */
export abstract class OrcaRuntimeWithRunningPaneMoves extends OrcaRuntimeWithRestartAgentPaneInPlace {
  abstract composerHoldsUnsentText(ptyId: string): boolean
  abstract readUnsentText(ptyId: string): Promise<boolean | null>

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
    refusalBeforeStop: (pty) => this.restartRefusalBeforeStop(pty),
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

  readonly claudeSessionMoves = new ClaudeSessionAccountMoves(
    this.runningAgentPanes,
    this.agentPaneRestarts,
    this.claudePaneMoves,
    {
      getSettings: () => this.store?.getSettings(),
      getAccounts: () => this.accounts.getClaudeAccountsSnapshot(),
      ptyOfPane: (paneKey) => this.getPtyRecordForPaneKey(paneKey),
      readFront: (ptyId) => readPaneFront(this.ptyController, ptyId, 'claude')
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
