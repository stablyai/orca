import { isAgentSessionId } from '../../identity/agent-session-id'

/** The chat a cross-model handoff continued from, saved on the new chat's record. */
export type AgentSessionContinuedFrom = {
  sessionId: string
}

export function isAgentSessionContinuedFrom(value: unknown): value is AgentSessionContinuedFrom {
  return (
    typeof value === 'object' &&
    value !== null &&
    'sessionId' in value &&
    isAgentSessionId(value.sessionId)
  )
}
