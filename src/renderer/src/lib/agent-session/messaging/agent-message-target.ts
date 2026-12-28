import type { AgentType } from '#shared/agent-status/contracts/agent-status-types'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'

export type StructuredSessionOtherWindowFallback = {
  hostId: ExecutionHostId
  agentSessionAgent?: AgentType
}

export type AgentMessageTarget =
  | { kind: 'terminal'; tabId: string; leafId: string }
  | {
      kind: 'structured-session'
      sessionId: string
      /** Set when the chat tab lives in another window of a split workspace (#88854). */
      otherWindow?: StructuredSessionOtherWindowFallback
    }
