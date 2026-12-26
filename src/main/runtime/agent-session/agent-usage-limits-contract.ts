import type {
  ClaudeAccountSelectionChange,
  ClaudeHostRunningSessionsMove
} from '#shared/agent-accounts/managed-account-types'
import type { StructuredAgentSessionHostDeps } from '../../native-chat/agent-session-wire/host/structured-agent-session-host-types'
import type { RuntimeCommands } from '../construction/runtime-commands-contract'
import type { RuntimeHost } from '../construction/runtime-host-contract'
import type { RuntimeOrchestration } from '../orchestration/runtime-orchestration-contract'
import type { AgentWorkers } from '../orchestration/workers/agent-workers-contract'
import type { WorkerRecovery } from '../orchestration/workers/worker-recovery-contract'
import type { PaneRestarts } from '../session-lifecycle/pane-restarts-contract'
import type { AntigravityRunningPaneMoves } from '../session-lifecycle/projection/antigravity-running-pane-account-move'
import type { StructuredChatHost } from '../session-tabs/chat/structured-chat-host-contract'
import type { TerminalInput } from '../terminal/input/terminal-input-contract'
import type { PtyHost } from '../terminal/lifecycle/pty-host-contract'
import type { HeadlessScreens } from '../terminal/output/headless-screens-contract'
import type { TerminalOutput } from '../terminal/output/terminal-output-contract'
import type { TerminalRecords } from '../terminal/records/terminal-records-contract'
import type { TerminalUsageLimit } from '../terminal/recovery/terminal-usage-limit'
import type { RuntimeWindow } from '../window-ownership/runtime-window-contract'
import type { SavedSessions } from '../workspaces/session-hosts/saved-sessions-contract'
import type { PaneAgents } from './status/pane-agents-contract'

/** Moves panes between accounts when one reaches its limit. */
export type AgentUsageLimits = {
  readonly antigravityPaneMoves: AntigravityRunningPaneMoves
  readonly terminalUsageLimit: TerminalUsageLimit

  onClaudeAccountSelected(
    change: ClaudeAccountSelectionChange
  ): Promise<ClaudeHostRunningSessionsMove | undefined>
  noteAutomaticSwitchPtyExited(ptyId: string): void
  /** Read the setting live so turning it off stops every pending automatic continuation. */
  usageLimitAutoContinueHostDeps(): StructuredAgentSessionHostDeps['usageLimitAutoContinue']
}

export type AgentUsageLimitsDeps = {
  window: RuntimeWindow
  host: RuntimeHost
  orchestration: RuntimeOrchestration
  records: TerminalRecords
  ptyHost: PtyHost
  sessions: SavedSessions
  output: TerminalOutput
  screens: HeadlessScreens
  agents: PaneAgents
  input: TerminalInput
  chatHost: StructuredChatHost
  restarts: PaneRestarts
  commands: RuntimeCommands
  workers: AgentWorkers
  recovery: WorkerRecovery
}

/** What the runtime service offers its callers from here. */
export const AGENT_USAGE_LIMITS_API = [
  'answerAntigravityAsk',
  'getAutomaticSwitchRuntime',
  'getAutomaticWorkStatus',
  'mcpStaleTerminals',
  'moveRunningClaudePanes',
  'moveUnheldAntigravityTerminals',
  'noteAntigravityTerminalLaunched',
  'onAntigravityAccountSwitched',
  'reconcileHydratedTerminalLimit',
  'reportMoveContinuation',
  'resumeAutomaticWork',
  'terminalUsageLimit'
] as const
