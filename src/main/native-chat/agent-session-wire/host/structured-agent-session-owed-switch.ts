import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { StructuredAgentId } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import type { StructuredAgentSessionTargetSelection } from '../../../../shared/agent-session/requests/structured-agent-session-send-mutation'

/** A switch a chat owes its next new turn though no message picked it (a bot Home whose agent changed). */
export type StructuredAgentSessionOwedSwitch = {
  target: (
    sessionId: string,
    record: AgentSessionRecord
  ) => StructuredAgentSessionTargetSelection | null
  /** Whether the agent can start where this chat runs; absent: assumed. */
  installed?: (agent: StructuredAgentId, record: AgentSessionRecord) => Promise<boolean>
  /** Hears every committed switch, picked or owed. */
  switched: (sessionId: string) => void
}

export type StructuredAgentSessionOwedSwitchDeps = {
  /** Absent: no chat owes a switch. */
  owedSwitch?: StructuredAgentSessionOwedSwitch
}
