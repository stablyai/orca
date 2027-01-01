import { useMemo } from 'react'
import type { AgentJournalSubmission } from '#shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionQueuedMessage } from '#shared/agent-session/requests/agent-session-queued-message-wire'
import type { StructuredAgentSessionOptimisticMessage } from '#shared/agent-session/view/structured-agent-session-message-projection'
import { steeringQueuedMessageEchoes } from '#shared/agent-session/view/structured-agent-session-steering-echoes'
import { pendingSendsOutsideQueuedCards } from '../../../queue/structured-agent-session-sending-queued-cards'
import type { StructuredAgentSessionPendingSend } from '@/lib/agent-session/messaging/structured-agent-session-pending-sends'

/** The sends the transcript draws before the host records them: queued ones stay in their cards, and
 *  a shared agent's held messages follow. */
export function useStructuredAgentSessionTranscriptPending(
  chat: {
    queuedMessages: readonly AgentSessionQueuedMessage[] | null
    queuePause: unknown
    submissions: readonly AgentJournalSubmission[]
    sendsWait: boolean
  },
  pending: readonly StructuredAgentSessionPendingSend[],
  isWorking: boolean,
  held: readonly StructuredAgentSessionOptimisticMessage[]
): readonly StructuredAgentSessionOptimisticMessage[] {
  const { queuedMessages, sendsWait, submissions } = chat
  const queuePaused = chat.queuePause !== null
  return useMemo(() => {
    const queuedIds = (queuedMessages ?? []).map((message) => message.messageId)
    const outside = pendingSendsOutsideQueuedCards(pending, queuedIds, sendsWait)
    const steering = steeringQueuedMessageEchoes(queuedMessages, submissions, pending, {
      agentWorking: isWorking,
      queuePaused
    })
    return steering.length > 0 || held.length > 0 ? [...outside, ...steering, ...held] : outside
  }, [held, isWorking, pending, queuePaused, queuedMessages, sendsWait, submissions])
}
