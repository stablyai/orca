import { randomUUID } from 'node:crypto'
import {
  AGENT_CONVERSATION_REFUSAL_CODES as CODES,
  type AgentConversationCommandResult
} from '../../../shared/agent-conversations/agent-conversation-contracts'
import {
  agentSessionConversationCommandFields,
  type AgentSessionConversationCommand
} from '../../../shared/agent-session/conversation-context/agent-session-conversation-command'
import { computeAgentSessionPayloadFingerprint } from '../../../shared/agent-session/lifecycle/operations/agent-session-mutation-envelope'
import { createStructuredAgentSessionOperationId } from '../../../shared/agent-session/lifecycle/operations/structured-agent-session-mutation'
import { structuredAgentSessionConversationFence } from '../../native-chat/agent-session-wire/host/structured-agent-session-provider-child'
import type { RpcContext } from '../rpc/core'
import {
  requireInstalledStructuredHost,
  structuredCallerFor
} from '../rpc/methods/structured-sessions/creation/structured-agent-session-gate'
import { resolveRunningAgentChat } from './agent-conversation-chat-target'
import { AgentConversationRefusal } from './agent-conversation-refusal'

/** `orca agent clear|compact`: the chat's own /clear or /compact, as its composer runs them: same
 *  tab and Orca session ID, refused while the chat is busy. Never reveals or focuses the chat. */
export async function runAgentConversationCommand(
  ctx: RpcContext,
  request: { id: string; command: AgentSessionConversationCommand }
): Promise<AgentConversationCommandResult> {
  const { command } = request
  const nothing = command === 'clear' ? 'Nothing was cleared.' : 'Nothing was compacted.'
  const { orcaSessionId, sessionId } = await resolveRunningAgentChat(
    ctx,
    request.id,
    nothing,
    `A terminal agent's /${command} is typed in its terminal.`
  )
  const host = await requireInstalledStructuredHost(ctx, sessionId)
  const store = host.deps.store
  if (
    command === 'compact' &&
    host.deps.agents.capabilities(store.requireWritableRecord(sessionId).provider)?.compact !== true
  ) {
    throw new AgentConversationRefusal(
      CODES.commandUnsupported,
      `Agent ${orcaSessionId} has no /compact in Orca. ${nothing}`
    )
  }
  const result = await host.conversationCommand(structuredCallerFor(ctx), {
    envelope: {
      sessionId,
      // On the host's clock: it refuses an operation ID minted outside its admission window.
      clientOperationId: createStructuredAgentSessionOperationId(
        randomUUID,
        host.deps.now?.() ?? Date.now()
      ),
      expectedRuntimeFence: structuredAgentSessionConversationFence(store, sessionId),
      payloadFingerprint: computeAgentSessionPayloadFingerprint({
        method: 'agentSession.conversationCommand',
        sessionId,
        fields: agentSessionConversationCommandFields(command)
      })
    },
    command
  })
  if (!result.ok) {
    return {
      status: 'refused',
      orcaSessionId,
      command,
      code: result.refusal.code,
      message: `${result.refusal.message} ${nothing}`
    }
  }
  if (result.value.error) {
    return {
      status: 'refused',
      orcaSessionId,
      command,
      code: CODES.commandFailed,
      message: result.value.error
    }
  }
  return { status: 'done', orcaSessionId, command, state: result.value.state }
}
