// What a bot request's sender reads while the request is still open: its receipt's note that delivery
// is not reading, and the one notice Orca sends if the chat's agent never started for it.
import type { BotRequestRecord } from './bot-request-view'

/** Said on a sent question or handoff (never status or a room's): delivery is not reading. */
export const BOT_REQUEST_UNREAD_NOTE =
  "Delivered, not read yet: Orca tells you if its chat's agent doesn't start for it."

/** The unread note on a receipt for another computer's bot: that computer's own Orca sends the
 *  notice, and an older one sends none, so it promises only what a current Orca does. */
export const BOT_REQUEST_UNREAD_NOTE_PAIRED =
  "Delivered, not read yet: if that computer runs a current Orca, it tells you if its chat's agent doesn't start for it."

/** A question or handoff sent to another computer's bot gets the unread note on its receipt;
 *  status mail expects nothing back. */
export function sentRequestAwaitsWord(type: string): boolean {
  return type === 'question' || type === 'handoff'
}

/** Why a request still open gets its one notice: its chat's agent did not start, so the send never
 *  reached it, and whether the send then waits as a Retry card there. */
export type BotRequestNotStarted = { card: boolean; reason?: string }

/** The notice a sender gets: it names the request, since no thread ties it to one, and never says
 *  the request ended, so the sender neither resends it nor takes it over unasked. */
export function botRequestNotStartedText(
  record: Pick<BotRequestRecord, 'toBotName' | 'purpose'>,
  request: { id: string; subject: string },
  why: BotRequestNotStarted
): string {
  const bot = record.toBotName
  const yours = `your ${record.purpose} ${request.id} (${JSON.stringify(request.subject)})`
  const reason = why.reason ? withoutResendAdvice(why.reason) : ''
  const couldnt = `${bot}'s chat didn't hand ${yours} to its agent${reason ? ` (${reason})` : ''}, so ${bot} hasn't read it yet.`
  return why.card
    ? `${couldnt} It waits as a Retry card in that chat, and a later turn won't send it on its own: ask ${bot}'s owner to press Retry there, or decide without it and tell ${bot} so it doesn't also do it.`
    : `${couldnt} Orca hands it over on that chat's next turn that starts, so don't send it again. To prompt one, send a short status follow-up to that chat.`
}

/** A failure's words are written for the chat's owner, and many end by telling them to send or try
 *  again. Quoted to a sender told not to send it again, those sentences contradict the notice, so
 *  only the sentences that say what went wrong are kept. */
function withoutResendAdvice(reason: string): string {
  return reason
    .split(/(?<=[.!?])\s+/)
    .filter((sentence) => !/\b(again|once more|resend)\b/i.test(sentence))
    .join(' ')
}
