// What a bot request's sender reads while the request is still open: its receipt's note that delivery
// is not reading, and the one notice Orca sends if the chat's agent never started for it or its chat
// waits on its owner.
import type { BotRequestRecord } from './bot-request-view'

/** Said on a sent question or handoff (never status or a room's): delivery is not reading. */
export const BOT_REQUEST_UNREAD_NOTE =
  "Delivered, not read yet: Quibo tells you if its chat's agent fails to start for it, and if that chat is stopped or closed, the message arrives on its next turn."

/** The unread note on a receipt for another computer's bot: that computer's own Orca sends the
 *  notice, and an older one sends none, so it promises only what a current Orca does. */
export const BOT_REQUEST_UNREAD_NOTE_PAIRED =
  "Delivered, not read yet: if that computer runs a current Quibo, it tells you if its chat's agent fails to start for it, and if that chat is stopped or closed, the message arrives on its next turn."

/** A question or handoff sent to another computer's bot gets the unread note on its receipt;
 *  status mail expects nothing back. */
export function sentRequestAwaitsWord(type: string): boolean {
  return type === 'question' || type === 'handoff'
}

/** Why a request still open gets its one notice: its chat's agent did not start, so the send never
 *  reached it, and whether the send then waits as a Retry card there. */
export type BotRequestNotStarted = { card: boolean; reason?: string }

/** No thread ties a notice to its request, so it names it. */
function namedRequest(
  record: Pick<BotRequestRecord, 'purpose'>,
  request: { id: string; subject: string }
): string {
  return `your ${record.purpose} ${request.id} (${JSON.stringify(request.subject)})`
}

/** The notice a sender gets: it never says the request ended, so the sender neither resends it nor
 *  takes it over unasked. */
export function botRequestNotStartedText(
  record: Pick<BotRequestRecord, 'toBotName' | 'purpose'>,
  request: { id: string; subject: string },
  why: BotRequestNotStarted
): string {
  const bot = record.toBotName
  const yours = namedRequest(record, request)
  const { reason } = why
  const couldnt = `${bot}'s chat didn't hand ${yours} to its agent${reason ? ` (${reason})` : ''}, so ${bot} hasn't read it yet.`
  const retryWarning = reason ? "If that reason tells you to send it or try again, don't: " : ''
  return why.card
    ? `${couldnt} ${retryWarning}${reason ? 'it' : 'It'} waits as a Retry card in that chat, and a later turn won't send it on its own. Ask ${bot}'s owner to press Retry there, or decide without it and tell ${bot} so it doesn't also do it.`
    : `${couldnt} ${retryWarning}Quibo hands it over on that chat's next turn that starts. To prompt one, reply to this message: the reply goes to that chat.`
}

/** The notice for a request whose chat waits on its owner: it may still answer, so the sender
 *  neither redoes it nor hears it ended. */
export function botRequestHeldText(
  record: Pick<BotRequestRecord, 'toBotName' | 'purpose'>,
  request: { id: string; subject: string }
): string {
  const bot = record.toBotName
  return `${bot}'s chat is waiting for its owner to approve or answer something, so ${bot} hasn't finished ${namedRequest(record, request)} yet. ${bot} continues once they respond there, and Quibo tells you if it ends without answering, so don't redo it. If it can't wait, decide without it and tell ${bot} so it doesn't also do it.`
}
