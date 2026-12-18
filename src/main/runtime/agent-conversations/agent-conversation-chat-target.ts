import { AGENT_CONVERSATION_REFUSAL_CODES as CODES } from '../../../shared/agent-conversations/agent-conversation-contracts'
import type { OrcaSessionId } from '../../../shared/agent-session/identity/orca-session-address'
import type { RpcContext } from '../rpc/core'
import { requireStructuredAgentAudience } from '../rpc/methods/structured-sessions/creation/structured-agent-session-gate'
import { resolveLineageRunningSession } from '../orchestration/addressing/session-lineage/structured-session-lineage'
import { resolveAgentConversation } from './agent-conversation-address'
import { AgentConversationRefusal } from './agent-conversation-refusal'

/** The chat an Orca session ID names, as the session that continues it now on this host.
 *  `nothing` ends every refusal ("Nothing was sent."); terminals and other hosts are refused. */
export async function resolveRunningAgentChat(
  ctx: RpcContext,
  id: string,
  nothing: string,
  terminalHint: string
): Promise<{ orcaSessionId: OrcaSessionId; sessionId: string }> {
  const resolved = await resolveAgentConversation(ctx.runtime, id)
  if (resolved.kind === 'terminal') {
    throw new AgentConversationRefusal(
      CODES.terminalUnsupported,
      `Agent ${resolved.orcaSessionId} is a terminal agent. ${terminalHint} ${nothing}`
    )
  }
  const { record, store, orcaSessionId } = resolved
  requireStructuredAgentAudience(ctx, record.provider)
  const running = resolveLineageRunningSession(store, record.sessionId)
  if (running.kind === 'other-host') {
    throw new AgentConversationRefusal(
      CODES.unavailable,
      `Agent ${orcaSessionId} runs on another host. Do this on that host, or add \`--environment <host>\`. ${nothing}`
    )
  }
  if (running.kind === 'unverifiable') {
    throw new AgentConversationRefusal(
      CODES.unavailable,
      `Orca can't verify agent ${orcaSessionId}'s current conversation after /clear. Open the agent in Orca and try again. ${nothing}`
    )
  }
  if (running.sessionId.startsWith('bot-group-')) {
    // As the chat's own send refuses: a group member speaks through its room, for its audience.
    throw new AgentConversationRefusal(
      CODES.unavailable,
      `Agent ${orcaSessionId} belongs to a bot group. Use the group's conversation instead. ${nothing}`
    )
  }
  return { orcaSessionId, sessionId: running.sessionId }
}
