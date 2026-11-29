// A re-check wake as the orchestration database holds it: Orca's item mail in the bot's Home Chat
// mailbox, with the note and the ask it names.
import { BOT_ITEM_MAIL_SENDER } from '../../shared/bots/bot-item-mail-sender'
import type { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import type { BotItemAskRecheckCandidate } from './bot-items-store'
import { BOT_ITEM_ASK_RECHECK_SUBJECT, botItemAskRecheckNote } from './bot-item-ask-recheck-note'

export function askRecheckMailbox(sessionId: string): string {
  return `orca_session_id:${sessionId}`
}

export function askRecheckSessionOf(handle: string): string | null {
  return handle.startsWith('orca_session_id:') ? handle.slice('orca_session_id:'.length) : null
}

/** Puts the wake in once. One already there (a crash after it went in) is left as it is and named
 *  by the mailbox it was addressed to, for the caller to check against the recorded recipient. */
export function insertAskRecheckMail(
  db: OrchestrationDb,
  messageId: string,
  sessionId: string,
  candidate: Pick<BotItemAskRecheckCandidate, 'uid' | 'number' | 'ask' | 'gist'>,
  askedFrom: () => string | null
): { inserted: true } | { inserted: false; to: string } {
  const present = db.getMessageById(messageId)
  if (present) {
    return { inserted: false, to: present.to_handle }
  }
  db.insertMessage({
    id: messageId,
    from: BOT_ITEM_MAIL_SENDER,
    to: askRecheckMailbox(sessionId),
    type: 'status',
    subject: BOT_ITEM_ASK_RECHECK_SUBJECT,
    body: botItemAskRecheckNote({
      number: candidate.number,
      ask: candidate.ask,
      gist: candidate.gist,
      askedFrom: askedFrom()
    }),
    payload: JSON.stringify({ recheck: { uid: candidate.uid, ask: `e${candidate.ask}` } }),
    orcaAuthored: 'item-mail'
  })
  return { inserted: true }
}
