import type { StructuredAgentSessionAdapterControls } from './structured-agent-session-adapter-account'
import type { AgentHistoryReader } from './structured-agent-session-history-refresh-input'

export type StructuredAgentAdapterControls = StructuredAgentSessionAdapterControls &
  AgentHistoryReader
