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

// Keep source offsets so quoted details and paths can be copied verbatim.
const DETAIL_TOKEN =
  /(`[^`]*`|"[^"]*"|\u201c[^\u201c\u201d]*\u201d|(?<!\w)'(?:[^']|(?<=\w)'(?=\w))*'(?!\w)|\u2018(?:[^\u2018\u2019]|(?<=\w)\u2019(?=\w))*\u2019(?!\w))|(?<!\S)[^\s`"'\u2018\u2019\u201c\u201d]*[/\\][^\s`"'\u2018\u2019\u201c\u201d]*/g
const QUOTED_SENTENCE_END = /[.!?]["'\u2019\u201d]$/
const SENTENCE_BREAK = /(?<=[.!?])\s+|$/g
const RESEND_VERB = /^(?:(?:and|or|then)\s+)?(?:send|try|run)\b/i
const RESEND_AGAIN = /\b(?:again|once more)\b/i
const RESEND_MESSAGE = /^(?:then\s+)?send (?:your|it|a message)\b/i
const TRAILING_RESEND = /[,;]?\s+(?:(?:and|or)(?:\s+then)?|then)\s+(?=(?:send|try|run)\b)/gi
const RECOVERY_AFTER_RESEND = /[,;]\s*(?:or|and|then)\s+/i

function withoutResendAdvice(reason: string): string {
  const prose = reason.replace(DETAIL_TOKEN, (span, quote: string | undefined) => {
    if (quote) {
      return QUOTED_SENTENCE_END.test(span)
        ? `${'_'.repeat(span.length - 1)}.`
        : '_'.repeat(span.length)
    }
    let end = span.length
    while (end > 0 && '.!?,;:)]}'.includes(span.charAt(end - 1))) {
      end--
    }
    return '_'.repeat(end) + span.slice(end)
  })
  const sentences: string[] = []
  let start = 0
  for (const boundary of prose.matchAll(SENTENCE_BREAK)) {
    const end = boundary.index
    const kept = withoutResendClause(
      reason.slice(start, end).trim(),
      prose.slice(start, end).trim()
    )
    if (kept) {
      sentences.push(kept)
    }
    start = end + boundary[0].length
  }
  return sentences.join(' ')
}

function isResendAdvice(prose: string): boolean {
  return RESEND_MESSAGE.test(prose) || (RESEND_VERB.test(prose) && RESEND_AGAIN.test(prose))
}

function withoutResendClause(sentence: string, prose: string): string {
  const trailing = [...prose.matchAll(TRAILING_RESEND)].at(-1)
  if (trailing && isResendAdvice(prose.slice(trailing.index + trailing[0].length))) {
    return `${sentence.slice(0, trailing.index).trimEnd()}.`
  }
  if (!isResendAdvice(prose)) {
    return sentence
  }
  const recovery = RECOVERY_AFTER_RESEND.exec(prose)
  if (recovery) {
    const rest = sentence.slice(recovery.index + recovery[0].length)
    return rest.charAt(0).toUpperCase() + rest.slice(1)
  }
  return ''
}
