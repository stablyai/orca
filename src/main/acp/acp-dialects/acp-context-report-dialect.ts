import type { AgentSessionContextReport } from '#shared/agent-session/conversation-context/agent-session-context-usage'
import type { AvailableCommand } from '../generated/acp-protocol.generated'
import type { AcpModelCommand } from './acp-model-command-dialect'

export type AcpContextReport = Pick<
  AgentSessionContextReport,
  'usedTokens' | 'windowTokens' | 'percentage' | 'categories'
>

/** The agent's own context breakdown command, answered without a model request. Only for an agent
 *  that answers prompts in the order sent and replies in one message, as the reply is hidden by
 *  its place before the answer. */
export type AcpContextReportCommand = {
  name: string
  /** Null when the reply is not a report. */
  read(reply: string): AcpContextReport | null
}

/** The agent's own context-window command, for models without a context_window config option. */
export type AcpContextWindowCommand = {
  /** Command name without the leading slash; checked against the agent's reported commands. */
  name: string
  text(value: string): string
  /** Whether the command reply confirms the requested window was applied. */
  accepted(reply: string): boolean
}

/** Commands Orca sends for itself, whose replies the chat does not show. */
export type AcpHiddenCommands = {
  /** The agent's own model command resolves selections its model option cannot name. */
  modelCommand?: AcpModelCommand
  contextReport?: AcpContextReportCommand
  contextWindowCommand?: AcpContextWindowCommand
  /** A session can opt in or withdraw its report with each command list. */
  advertisedContextReport?: {
    command: AcpContextReportCommand
    enabled(commands: readonly AvailableCommand[]): boolean
  }
}
