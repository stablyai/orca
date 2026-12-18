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
  // A plugin's approval is checked again here, after the waits above, and by the host under the
  // chat's serialized admission, right before the command changes the chat.
  const assertActive = ctx.plugin?.assertActive
  assertActive?.()
  const store = host.deps.store
  if (
    command === 'compact' &&
    host.deps.agents.capabilities(store.requireWritableRecord(sessionId).provider)?.compact !== true
  ) {
    return {
      status: 'refused',
      orcaSessionId,
      command,
      code: CODES.commandUnsupported,
      message: `Agent ${orcaSessionId} has no /compact in Orca. ${nothing}`
    }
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
    command,
    ...(assertActive ? { assertActive } : {})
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
  const { value } = result
  // `unknown`: taken, but it may still run, so it is not a refusal.
  if (value.state === 'unknown') {
    return { status: 'done', orcaSessionId, command, state: 'unknown' }
  }
  if (value.error) {
    return {
      status: 'refused',
      orcaSessionId,
      command,
      code: CODES.commandFailed,
      message: value.error
    }
  }
  // A clear is done when it answers; a compaction has only started (or, behind a working turn,
  // queued as its composer queues it) and finishes later in the chat.
  const state = command === 'clear' ? 'completed' : value.queued ? 'queued' : 'started'
  return { status: 'done', orcaSessionId, command, state }
}
