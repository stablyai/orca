import type { AgentIdentityResult } from '../../../shared/agent-conversations/agent-identity-contracts'
import { AGENT_CONVERSATION_REFUSAL_CODES as CODES } from '../../../shared/agent-conversations/agent-conversation-contracts'
import type { RpcContext } from '../rpc/core'
import { resolveAgentConversation } from './agent-conversation-address'
import { AgentConversationRefusal } from './agent-conversation-refusal'
import { resolveLineageRunningSession } from '../orchestration/addressing/session-lineage/structured-session-lineage'
import {
  installedStructuredSessionHost,
  requireStructuredAgentAudience
} from '../rpc/methods/structured-sessions/creation/structured-agent-session-gate'
import { projectAgentIdentity } from './agent-identity-projection'

export async function readAgentIdentity(ctx: RpcContext, id: string): Promise<AgentIdentityResult> {
  const resolved = await resolveAgentConversation(ctx.runtime, id)
  if (resolved.kind !== 'chat') {
    throw new AgentConversationRefusal(
      CODES.terminalUnsupported,
      'Execution identity observations are available for structured chats only.'
    )
  }
  const running = resolveLineageRunningSession(resolved.store, resolved.record.sessionId)
  if (running.kind !== 'here') {
    throw new AgentConversationRefusal(
      CODES.unavailable,
      'This host cannot prove the current conversation. Query its execution host.'
    )
  }
  requireStructuredAgentAudience(ctx, running.record.provider)
  const host = installedStructuredSessionHost(ctx, running.sessionId)
  const execution = host?.readExecutionIdentity(running.sessionId) ?? null
  const latest = resolveLineageRunningSession(resolved.store, resolved.record.sessionId)
  if (
    latest.kind !== 'here' ||
    latest.sessionId !== running.sessionId ||
    latest.record.currentFence !== running.record.currentFence ||
    latest.record.provider !== running.record.provider
  ) {
    throw new AgentConversationRefusal(CODES.unavailable, 'The identity changed during this read.')
  }
  return projectAgentIdentity(
    resolved.orcaSessionId,
    latest.record,
    ctx.runtime.getRuntimeId(),
    Date.now(),
    execution
  )
}
