import type { AgentSessionContextReport } from '../../../shared/agent-session/conversation-context/agent-session-context-usage'

export type AcpContextReport = Pick<
  AgentSessionContextReport,
  'usedTokens' | 'windowTokens' | 'percentage' | 'categories'
>

/** The agent's own context breakdown command, answered without a model request. */
export type AcpContextReportCommand = {
  name: string
  /** Null when the reply is not a report. */
  read(reply: string): AcpContextReport | null
}
