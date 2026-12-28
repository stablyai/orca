import type { AgentSessionContextReportResult } from '../../../../shared/agent-session/conversation-context/agent-session-context-details'

export type StructuredAgentSessionAdapterContextReport = {
  /** What each context category holds, from the running agent; never starts one. */
  readContextReport?(sessionId: string): Promise<AgentSessionContextReportResult>
}
