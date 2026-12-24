import type { AutomaticSwitchTerminalAdapter } from '../../../providers/accounts/automatic-switch-adapter'
import type { AgentProviderSessionMetadata } from '../../../../shared/agent-session/lifecycle/agent-session-resume'
import type { ClaudeAccountSwitchRunningSessions } from '../../../../shared/agent-accounts/claude/claude-account-switch-settings'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'

export type AgyTerminal = {
  pty: RuntimePtyWorktreeRecord
  session: AgentProviderSessionMetadata | null
  account: string
  limitedPaneKey?: string
}
export type AgyTerminalNote = {
  account: string
  conversationId: string | null
  exit: () => void
  inferred?: true
}

/** Continues usage-limited terminals on the new account; `done` settles once it has tried each. */
export type LimitedAgyRecovery = {
  terminal: AutomaticSwitchTerminalAdapter
  done: Promise<unknown>
}

export type AntigravityHostSwitch = {
  from: string | null
  /** Null preserves terminal ownership while a native write is still unverified. */
  to: string | null
  /** The window that switched restarts the terminals it shows; the host only lists them. */
  movesRunningSessions?: true
  /** The switching client's choice; absent, this host's setting decides. */
  runningSessions?: ClaudeAccountSwitchRunningSessions
  keepRunning?: true
  recoverLimited?: LimitedAgyRecovery
  /** True when repairing drift on the already-selected account; unnoted terminals stay on `to` when `from` is a saved account. */
  repair?: true
}

export type AntigravityUnheldTerminalsMove = {
  previousAccountId: string | null
  accountId: string
  /** Terminals the window listed but shows no pane for. */
  ptyIds: readonly string[]
  runningSessions: ClaudeAccountSwitchRunningSessions
}
