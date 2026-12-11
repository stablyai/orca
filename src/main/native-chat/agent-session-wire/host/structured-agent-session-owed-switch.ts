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
  /** A send names the agent the chat runs; `picked` when the person chose it in the chat (with options),
   *  not the composer's own stamp. True when the host owns this chat's agent: the name is then dropped. */
  named: (sessionId: string, picked: boolean) => boolean
  /** Hears every committed switch, picked or owed. */
  switched: (sessionId: string) => void
}

/** Per chat session: the agent its owed switch was last kept off, published so its composer shows the truth. */
export const owedSwitchKeptOff = new WeakMap<object, StructuredAgentId>()

export type StructuredAgentSessionOwedSwitchDeps = {
  /** Absent: no chat owes a switch. */
  owedSwitch?: StructuredAgentSessionOwedSwitch
}
