import { HEADLESS_RUNTIME_WINDOW_ID } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import { AntigravityRunningPaneMoves } from '../../session-lifecycle/projection/antigravity-running-pane-account-move'
import { ClaudeAccountSwitchNotices } from '../../session-lifecycle/projection/claude-account-switch-window-notice'
import { readPaneFront } from '../../session-lifecycle/projection/agent-pane-foreground-read'
import { ClaudeRunningPaneMoves } from '../../session-lifecycle/projection/claude-running-pane-account-move'
import { ClaudeSessionAccountMoves } from '../../session-lifecycle/projection/claude-session-account-move'
import { McpStaleTerminals } from '../../session-lifecycle/projection/mcp-stale-terminal-restart'
import type { AgentUsageLimitsDeps } from '../agent-usage-limits-contract'
import { tellPaneHeld } from './held-pane-notice'

export type AccountPaneMoves = ReturnType<typeof createAccountPaneMoves>

/** What restarts running panes after the account or the settings they launched with changed. */
export function createAccountPaneMoves({
  window,
  events,
  host,
  records,
  ptyHost,
  agents,
  input,
  restarts,
  recovery
}: AgentUsageLimitsDeps) {
  const { runningAgentPanes, agentPaneRestarts } = restarts
  const getSettings = () => host.store?.getSettings()
  const getAccounts = () => host.accounts.getClaudeAccountsSnapshot()
  const hasNoWindow = () => window.authoritativeWindowId === HEADLESS_RUNTIME_WINDOW_ID

  const claude = new ClaudeRunningPaneMoves(runningAgentPanes, agentPaneRestarts, {
    getSettings,
    getAccounts,
    tellWindowPaneHeld: (ptyId, worktreeId) =>
      tellPaneHeld({ window, events }, ptyId, { agent: 'claude', worktreeId })
  })
  const claudeSession = new ClaudeSessionAccountMoves(
    runningAgentPanes,
    agentPaneRestarts,
    claude,
    {
      getSettings,
      getAccounts,
      ptyOfPane: (paneKey) => records.getPtyRecordForPaneKey(paneKey),
      readFront: (ptyId) => readPaneFront(ptyHost.ptyController, ptyId, 'claude')
    }
  )
  const claudeSwitchNotices = new ClaudeAccountSwitchNotices(claude, {
    getSettings,
    getAccountsWithFolders: () => host.accounts.getClaudeAccountsSnapshot('folders'),
    hasNoWindow,
    getNotifier: () => window.notifier,
    readUnsentText: (ptyId) => input.readUnsentText(ptyId),
    runsClaude: (ptyId) => agents.getPaneTerminalAgent(ptyId) === 'claude'
  })
  const antigravity = new AntigravityRunningPaneMoves(runningAgentPanes, agentPaneRestarts, {
    getSettings,
    hasNoWindow,
    tellWindow: (change) => window.notifier?.accountSelectedElsewhere('antigravity', change),
    tellWindowPaneHeld: (ptyId, worktreeId) =>
      tellPaneHeld({ window, events }, ptyId, { agent: 'antigravity', worktreeId }),
    mayRestartWorker: (pane) => recovery.capturePaneRestartWorker(pane).eligible()
  })
  const mcpStale = new McpStaleTerminals(runningAgentPanes, agentPaneRestarts, {
    getSettings,
    readClaudeAccounts: () => host.accounts.readClaudeAccountsAsync(),
    claudeRestartNoteOf: (pty) => claude.restartNoteOf(pty),
    wslDistroOf: (ptyId) => ptyHost.wslDistroOf(ptyId)
  })
  return { claude, claudeSession, claudeSwitchNotices, antigravity, mcpStale }
}
