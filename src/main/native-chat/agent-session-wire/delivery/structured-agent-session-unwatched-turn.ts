import type {
  AgentJournalMessageItem,
  AgentJournalSubmission
} from '#shared/agent-session/journal/agent-session-journal-types'
import { orchestrationMailNotice } from '#shared/agent-session/journal/agent-session-message-source'
import type { AgentSessionJournal } from '../../agent-session-journal/store/journal-store'

/** Proof that no automation run, `agent send --wait`, connector or bot request reads how the turn
 *  this message opens ends. Those senders leave no stamp of a person, so anything else is unknown. */
export async function opensUnwatchedTurn(
  journal: { queuedMessages: Pick<AgentSessionJournal['queuedMessages'], 'get'> },
  submission: Pick<AgentJournalSubmission, 'queuedMessageId'>,
  body: AgentJournalMessageItem
): Promise<boolean> {
  if (
    body.origin ||
    body.asker ||
    body.automationRun ||
    body.memorySource ||
    body.connectorConversation ||
    body.connectorDelivery ||
    body.connectorClaim
  ) {
    return false
  }
  if (body.from) {
    const { senders } = body.from
    return (
      orchestrationMailNotice(body.from) !== null &&
      senders.length > 0 &&
      senders.every(
        (sender) =>
          sender.relation === 'worker' &&
          !sender.toConversation &&
          !sender.answerDeliveryId &&
          !sender.bot &&
          !sender.teammate
      )
    )
  }
  if (body.typedBy?.by !== 'host' && body.typedBy?.by !== 'device') {
    return false
  }
  // Editing an automation's queued prompt stamps the editor on it, and its run still waits.
  return (
    submission.queuedMessageId === undefined ||
    (await journal.queuedMessages.get(submission.queuedMessageId))?.unattended === false
  )
}
