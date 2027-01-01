import { useMemo } from 'react'
import type { AgentJournalSubmission } from '#shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionQueuedMessage } from '#shared/agent-session/requests/agent-session-queued-message-wire'
import type { StructuredAgentSessionOptimisticMessage } from '#shared/agent-session/view/structured-agent-session-message-projection'
import { steeringQueuedMessageEchoes } from '#shared/agent-session/view/structured-agent-session-steering-echoes'

/** The sends the transcript draws before their journal row: this phone's own, and every steer the host still holds. */
export function useMobileStructuredTranscriptPending(
  chat: {
    queuedMessages: readonly AgentSessionQueuedMessage[] | null
    queuePause: unknown
    submissions: readonly AgentJournalSubmission[]
  },
  sends: readonly StructuredAgentSessionOptimisticMessage[],
  agentWorking: boolean
): readonly StructuredAgentSessionOptimisticMessage[] {
  const { queuedMessages, submissions } = chat
  const queuePaused = chat.queuePause !== null
  return useMemo(() => {
    const steering = steeringQueuedMessageEchoes(queuedMessages, submissions, sends, {
      agentWorking,
      queuePaused
    })
    const held = new Set(steering.map((message) => message.clientMessageId))
    return steering.length > 0
      ? [...sends.filter((send) => !held.has(send.clientMessageId)), ...steering]
      : sends
  }, [agentWorking, queuePaused, queuedMessages, sends, submissions])
}
