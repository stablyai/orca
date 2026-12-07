import type { StructuredAgentSessionDeliveryLoopDeps } from './structured-agent-session-delivery-loop-deps'
import {
  recordStructuredAgentSessionDeliveryFailure,
  type startThatFailedWhileQueued
} from '../startup/structured-agent-session-start-failure-row'

type StartFailure = NonNullable<Awaited<ReturnType<typeof startThatFailedWhileQueued>>>
export async function failStructuredAgentSessionDelivery(
  deps: StructuredAgentSessionDeliveryLoopDeps,
  sessionId: string,
  failure: StartFailure,
  clientMessageId: string | null
): Promise<'continue'> {
  const session = deps.sessions.get(sessionId)
  if (session) {
    await recordStructuredAgentSessionDeliveryFailure(
      { journal: session.journal, fence: deps.conversationFence(sessionId) },
      failure,
      await deps.failureTextContext(sessionId),
      clientMessageId
    )
  }
  return 'continue'
}
