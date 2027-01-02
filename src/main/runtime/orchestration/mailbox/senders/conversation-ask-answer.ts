// Mail answering a request a chat sent another bot while its conversation's turn ran: the answer, or
// the notice that none came, finishes that ask, so it goes back where the ask came from. So does
// item mail carrying the owner's answer to a question the chat asked during such a turn.
import type { OrchestrationDb } from '../../db/orchestration-db'
import type { MessageRow } from '../../db/orchestration-records'
import { botRequestRecord } from '../../../rpc/methods/orchestration/messaging/bot-request-record'
import { requestNamed } from '../../federation/client-asks/client-ask-replies'
import { canonicalOrcaSessionId } from '../../addressing/session-lineage/canonical-orca-session-id'
import { isOrcaSessionId } from '#shared/agent-session/identity/orca-session-address'
import { BOT_ITEM_MAIL_SENDER } from '#shared/bots/items/bot-item-mail-sender'

const sameSession = (a: string, b: string): boolean =>
  a === b ||
  (isOrcaSessionId(a) &&
    isOrcaSessionId(b) &&
    canonicalOrcaSessionId(a) === canonicalOrcaSessionId(b))

/** Whether Orca's item mail carries the owner's answer to a question the reading chat asked; item
 *  mail answers no request, so this is its whole check. */
function answersItemAsk(payloadText: string | null, readerSessionId: string): boolean {
  if (!payloadText) {
    return false
  }
  try {
    const payload: unknown = JSON.parse(payloadText)
    return (
      typeof payload === 'object' &&
      payload !== null &&
      'askedInConversation' in payload &&
      typeof payload.askedInConversation === 'string' &&
      sameSession(payload.askedInConversation, readerSessionId)
    )
  } catch {
    return false
  }
}

/** Whether this mail answers a request, or an item question, the reading chat sent from a turn its
 *  conversation owned. The request it names decides, never its thread, which other mail can share. */
export function answersConversationAsk(
  db: OrchestrationDb | null,
  message: Pick<MessageRow, 'id' | 'from_handle' | 'payload' | 'reply_to'>,
  readerSessionId: string | undefined
): boolean {
  if (!readerSessionId) {
    return false
  }
  if (message.from_handle === BOT_ITEM_MAIL_SENDER) {
    return answersItemAsk(message.payload, readerSessionId)
  }
  const requestId = requestNamed(message.reply_to, message.payload)
  const record = db && requestId ? botRequestRecord(db, requestId) : null
  return (
    db !== null &&
    record?.askedInConversation !== undefined &&
    sameSession(record.askedInConversation, readerSessionId) &&
    cameFromAsked(db, message.id, record.peerConversation)
  )
}

/** Mail from another computer answers only what this Orca sent on that same conversation. Mail that
 *  crossed from none is this Orca's own: a local answer, or its notice that a pairing ended. */
function cameFromAsked(
  db: OrchestrationDb,
  messageId: string,
  peerConversation: string | undefined
): boolean {
  const route = db.peerMail.getPeerMailMessage(messageId)
  return route === undefined || route.conversation_id === peerConversation
}
