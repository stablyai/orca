import type { AgentSessionDeliveryFact } from '../../../../shared/agent-session/requests/structured-agent-session-send-settlement'
import type { AgentSessionJournal } from '../../agent-session-journal/journal-store'
import type { CommandReceiptRead } from '../../agent-session-journal/writing/command-receipt-table'
import {
  structuredSendAnswer,
  type StructuredSendAnswer
} from './structured-agent-session-queued-send-answer'

export type StructuredSendDeliveryAnswer = StructuredSendAnswer & {
  submission?: AgentSessionDeliveryFact
  ownedByQueue?: true
}

/** The send's answer, read in journal order; with `includeSubmission`, also its delivery facts
 *  and whether a waiting or returned queue card still owns it. */
export function structuredSendDeliveryAnswer(
  journal: AgentSessionJournal,
  readReceipt: (operationId: string) => CommandReceiptRead | Promise<CommandReceiptRead>,
  sessionId: string,
  messageId: string,
  includeSubmission: boolean
): Promise<StructuredSendDeliveryAnswer> {
  return journal.readInOrder(async () => {
    const answer = await structuredSendAnswer(journal, readReceipt, sessionId, messageId)
    if (!includeSubmission) {
      return answer
    }
    const submission = await journal.reads.submission(messageId)
    const card = await journal.queuedMessages.get(
      submission?.keptAsQueuedMessageId ?? submission?.queuedMessageId ?? messageId
    )
    const queued = card?.state === 'waiting' || card?.state === 'returned'
    return {
      ...answer,
      ...(submission
        ? {
            submission: {
              clientMessageId: submission.clientMessageId,
              dispatchState: submission.dispatchState,
              reason: submission.reason,
              rejection: submission.rejection,
              queuedMessageId: submission.queuedMessageId,
              keptAsQueuedMessageId: submission.keptAsQueuedMessageId
            }
          }
        : {}),
      ...(queued ? { ownedByQueue: true as const } : {})
    }
  })
}
