// What a bot request's sender reads while the request is still open: its receipt's note that delivery
// is not reading, and the one word Orca sends if the chat can't start or doesn't take it.
import type { BotRequestRecord } from './bot-request-view'

/** Said on a sent question or handoff (never status or a room's): delivery is not reading. */
export const BOT_REQUEST_UNREAD_NOTE =
  "Delivered is not read yet: Orca tells you if its chat doesn't hand it to its agent or doesn't take it."

/** The unread note on a receipt for another computer's bot: that computer's own Orca sends the
 *  word, and an older one sends none, so it promises only what a current Orca does. */
export const BOT_REQUEST_UNREAD_NOTE_PAIRED =
  "Delivered is not read yet: if that computer runs a current Orca, it tells you if its chat doesn't hand it to its agent or doesn't take it."

/** A question or handoff sent to another computer's bot gets the unread note on its receipt;
 *  status mail expects nothing back. */
export function sentRequestAwaitsWord(type: string): boolean {
  return type === 'question' || type === 'handoff'
}

/** Why a request still open gets its one word to the sender: its chat didn't hand it to the agent
 *  (and whether it then waits as a Retry card there), or it sat untaken, with the chat's hold when
 *  one is known. */
export type BotRequestPendingWhy =
  | { kind: 'not-started'; card: boolean; reason?: string }
  | { kind: 'untaken'; hold?: string }

/** The pending word a sender gets: it names the request, since no thread ties it to one, and never
 *  says the request ended, so the sender neither resends it nor takes it over unasked. */
export function botRequestPendingText(
  record: Pick<BotRequestRecord, 'toBotName' | 'purpose'>,
  request: { id: string; subject: string },
  why: BotRequestPendingWhy
): string {
  const bot = record.toBotName
  const yours = `your ${record.purpose} ${request.id} (${JSON.stringify(request.subject)})`
  if (why.kind === 'not-started') {
    const couldnt = `${bot}'s chat didn't hand ${yours} to its agent${why.reason ? ` (${why.reason})` : ''}, so ${bot} hasn't read it yet.`
    return why.card
      ? `${couldnt} It waits as a Retry card in that chat, and a later turn won't send it on its own: ask ${bot}'s owner to press Retry there, or decide without it and tell ${bot} so it doesn't also do it.`
      : `${couldnt} Orca hands it over on that chat's next turn that starts, so don't send it again. To prompt one, send a short status follow-up to that chat.`
  }
  const hold =
    why.hold ?? 'Nothing is running in that chat for it; its owner may need to open or continue it.'
  return `${bot}'s chat hasn't taken ${yours} yet. ${hold} It is still open: don't send it again, and its answer still comes to you.`
}
