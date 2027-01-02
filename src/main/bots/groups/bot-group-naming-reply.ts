import { botGroupTurnReplyText, type BotGroupMessage } from '#shared/bots/groups/bot-group'
import {
  sliceAtCodeUnitLimit,
  sliceFromCodeUnitStart,
  sliceTailAtCodeUnitLimit
} from '#shared/text/surrogate-safe-text-slice'

/** A finished member turn's reply: whole, as mentions read it, and as saved for room history. */
export type GroupMemberReply = { full: string; text: string }

/** Around a mention past the saved tail of a long reply: what a woken member is asked to do. */
const EXCERPT_BEFORE = 1_000
const EXCERPT_AFTER = 3_000

/** Fit each recipient's mention before deciding how many earlier messages can stay. */
export function namingExcerpt(
  author: BotGroupMessage['author'],
  reply: GroupMemberReply,
  mentionAt: number,
  limit: number,
  answer?: string,
  mask?: (text: string) => string
): string {
  const savedFrom = reply.full.length - reply.text.length
  const inSaved = mentionAt >= savedFrom
  let source = inSaved ? reply.text : reply.full
  let at = inSaved ? mentionAt - savedFrom : mentionAt
  if (mask) {
    // Mask before slicing through a path. The mention's offset changes with the prefix.
    const prefix = mask(reply.full.slice(0, mentionAt))
    const full = prefix + mask(reply.full.slice(mentionAt))
    source = inSaved ? sliceTailAtCodeUnitLimit(full, reply.text.length) : full
    at = prefix.length - (full.length - source.length)
    answer = answer && mask(answer)
  }
  let before = inSaved ? at : EXCERPT_BEFORE
  let after = inSaved ? source.length - at : EXCERPT_AFTER
  let text = excerpt(source, at, before, after)
  const fits = (words: string, budget = limit) =>
    words.length <= budget && JSON.stringify([{ author, text: words }]).length <= budget
  const whole = answer ? (botGroupTurnReplyText(text, answer) ?? text) : text
  if (fits(whole)) {
    return whole
  }
  // Keep space for a separate peer answer, including the two escaped newlines.
  const reserved = answer ? Math.min(Math.floor(limit / 2), JSON.stringify(answer).length + 2) : 0
  while ((before || after) && !fits(text, limit - reserved)) {
    const radius = Math.floor(Math.max(before, after) / 2)
    before = Math.min(before, radius)
    after = Math.min(after, radius)
    text = excerpt(source, at, before, after)
  }
  if (!answer) {
    return text
  }
  const joined = botGroupTurnReplyText(text, answer)
  if (!joined || joined === text) {
    return text
  }
  if (fits(joined)) {
    return joined
  }
  // Answers accumulate on this turn. Keep the latest correction as well as the beginning.
  const max = Math.min(Math.floor(limit / 4), Math.floor((answer.length - 1) / 2))
  for (let size = max; size > 0; size = Math.floor(size / 2)) {
    const start = sliceAtCodeUnitLimit(answer, size)
    const end = sliceFromCodeUnitStart(answer, answer.length - size)
    const shorter = `${text}\n\n${start}…${end}`
    if (fits(shorter)) {
      return shorter
    }
  }
  return text
}

/** `source` from `before` units ahead of `at` to `after` units past it, marked where cut. */
function excerpt(source: string, at: number, before: number, after: number): string {
  const from = Math.max(0, at - before)
  const to = Math.min(source.length, at + after)
  const text = sliceFromCodeUnitStart(sliceAtCodeUnitLimit(source, to), from)
  return `${from > 0 ? '…' : ''}${text}${to < source.length ? '…' : ''}`
}
