import {
  AGENT_CONVERSATION_REFUSAL_CODES as CODES,
  type AgentContextResult
} from '../../../shared/agent-conversations/agent-conversation-contracts'
import { contextTokensFromUsage } from '../../../shared/agent-session/conversation-context/agent-session-context-usage'
import type { RpcContext } from '../rpc/core'
import {
  requireInstalledStructuredHost,
  requireStructuredAgentAudience
} from '../rpc/methods/structured-sessions/creation/structured-agent-session-gate'
import { resolveLineageRunningSession } from '../orchestration/addressing/session-lineage/structured-session-lineage'
import type { ResolvedAgentConversation } from './agent-conversation-address'
import { AgentConversationRefusal } from './agent-conversation-refusal'

/** How full a chat's context window is, read from its own history: never starts or wakes it.
 *  Terminal agents keep no such history in Orca, so they are refused. */
export async function readAgentConversationContext(
  ctx: RpcContext,
  resolved: ResolvedAgentConversation
): Promise<AgentContextResult> {
  const { orcaSessionId } = resolved
  if (resolved.kind !== 'chat') {
    throw new AgentConversationRefusal(
      CODES.terminalUnsupported,
      `Agent ${orcaSessionId} runs in a terminal; Orca records context usage only for chats.`
    )
  }
  requireStructuredAgentAudience(ctx, resolved.record.provider)
  // After /clear the root ID names the chat that continues the conversation now.
  const running = resolveLineageRunningSession(resolved.store, resolved.record.sessionId)
  if (running.kind !== 'here') {
    throw new AgentConversationRefusal(
      CODES.unavailable,
      running.kind === 'other-host'
        ? `Agent ${orcaSessionId} runs on another host. Ask there, or add \`--environment <host>\`.`
        : `Orca can't verify agent ${orcaSessionId}'s current conversation after /clear. Open the agent in Orca and try again.`
    )
  }
  const host = await requireInstalledStructuredHost(ctx, running.sessionId)
  const { used, window } = await host.reads.contextUsage(running.sessionId)
  if (!used || used.kind === 'unknown') {
    throw new AgentConversationRefusal(
      CODES.noContext,
      used
        ? `Agent ${orcaSessionId}'s context size is unknown since it was compacted, cleared or switched models; it is measured again on its next reply.`
        : `Agent ${orcaSessionId} has no recorded context usage yet; it is recorded with its first reply.`
    )
  }
  const contextTokens =
    used.kind === 'report' ? used.usedTokens : contextTokensFromUsage(used.usage)
  const windowTokens = used.kind === 'report' ? used.windowTokens : (window?.tokens ?? null)
  return {
    orcaSessionId,
    agent: resolved.record.provider,
    contextTokens,
    windowTokens,
    percentage:
      used.kind === 'report'
        ? used.percentage
        : windowTokens
          ? Math.round((contextTokens / windowTokens) * 100)
          : null,
    source: used.kind,
    measuredAt: used.capturedAt
  }
}
