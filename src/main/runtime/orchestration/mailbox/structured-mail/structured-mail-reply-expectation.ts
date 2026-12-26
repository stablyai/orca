// Fallback for mail outside a conversation. The turn checks isConversationReport first.
import { isBotGroupMemberSession } from '../../../../../shared/bots/groups/bot-group'
import type { MailSourceMessage } from './structured-mail-sender-evidence'

/** Mail Orca cannot read, or a bot answer not marked as staying in Orca, keeps the reply check. */
function owesReply(message: MailSourceMessage): boolean {
  let payload: unknown
  try {
    payload = message.payload ? JSON.parse(message.payload) : null
  } catch {
    return true
  }
  return (
    typeof payload === 'object' &&
    payload !== null &&
    'botAnswer' in payload &&
    !('answerStaysInOrca' in payload && payload.answerStaysInOrca === true)
  )
}

/** The notice field for mail none of whose messages owes a reply; empty otherwise. A group room
 *  shows the member's final message on its worker's report as the answer, so that report owes one. */
export function structuredMailReplyExpectation(
  batch: readonly MailSourceMessage[],
  sessionId: string | undefined
): { replyExpected?: false } {
  const inRoom = isBotGroupMemberSession(sessionId)
  const owed = batch.some(
    (message) => (inRoom && message.type === 'worker_done') || owesReply(message)
  )
  return batch.length > 0 && !owed ? { replyExpected: false } : {}
}
