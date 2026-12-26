import type { AgentSessionContextUsage } from '../../../../shared/agent-session/conversation-context/agent-session-context-usage'
import type { AgentJournalCursor } from '../../../../shared/agent-session/journal/agent-session-journal-identity'
import type { AgentSessionOptionsResult } from '../../../../shared/agent-session/options/protocol/agent-session-options-result'
import type { StructuredAgentSessionMutationContext } from '../operations/structured-agent-session-mutation-context'

/** The chat's context usage for its clients, and whether its agent can itemise it. */
export function contextUsageReport(
  current: AgentSessionContextUsage | undefined,
  floor: AgentJournalCursor | null,
  agents: Pick<StructuredAgentSessionMutationContext['deps']['agents'], 'registration'>,
  agent: string
): Pick<AgentSessionOptionsResult, 'contextUsage'> {
  return current
    ? {
        contextUsage: {
          current,
          ...(floor ? { contextFloor: floor } : {}),
          ...(agents.registration(agent)?.adapter.readContextReport ? { details: true } : {})
        }
      }
    : {}
}
