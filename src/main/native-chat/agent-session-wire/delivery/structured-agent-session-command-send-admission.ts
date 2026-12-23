import type { AgentSessionSendResult } from '../../../../shared/agent-session/agent-session-wire'
import type { StructuredAgentSessionMutationContext } from '../operations/structured-agent-session-mutation-context'
import type { TurnOutcome } from '../operations/structured-agent-session-turns'
import {
  compactionAdmissionBlocked,
  type ConversationCommandAdmissionContext
} from '../operations/structured-conversation-command-admission'
import {
  admitStructuredAgentSessionSend,
  maybeQueueStructuredAgentSessionSend,
  type SendContext,
  type StructuredSendAdmissionParams
} from './structured-agent-session-send-admission'

/** A command runs now only past the composer's command gate; behind work it queues as a card. */
export async function admitStructuredAgentSessionCommandSend(
  context: StructuredAgentSessionMutationContext,
  ctx: SendContext & ConversationCommandAdmissionContext,
  params: StructuredSendAdmissionParams
): Promise<TurnOutcome<AgentSessionSendResult>> {
  const queued = await maybeQueueStructuredAgentSessionSend(context, ctx, params)
  if (queued) {
    return queued
  }
  const record = context.deps.store.getRecord(ctx.sessionId)
  const refusal = record && (await compactionAdmissionBlocked(context, ctx, record))
  return refusal ? { ok: false, refusal } : admitStructuredAgentSessionSend(context, ctx, params)
}
