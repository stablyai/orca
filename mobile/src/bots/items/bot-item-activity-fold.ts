// Default folding for an item's Activity on mobile: answered asks fold to a one-line summary, and
// entries before an active waiting ask fold behind "Show N earlier" so the current question stays in focus.
import { botItemAnswerWords } from '../../../../src/shared/bots/items/bot-item-answer-lines'
import {
  botItemQuestionLine,
  botItemQuestionShape
} from '../../../../src/shared/bots/items/bot-item-ask'
import type { BotItemActivityEntry } from '../../../../src/shared/bots/items/bot-item-activity'
import { botItemCommentImages } from '../../../../src/shared/bots/items/bot-items'
import type { BotItemAskEnd } from '../../../../src/shared/bots/items/bot-item-question-answers'

export type BotItemFoldedAskSummary = {
  total: number
  answeredCount: number
  question: string
  answer: string | null
  ended: BotItemAskEnd | null
}

/** Splits visible Activity entries around the active waiting ask. When the live ask has no body or
 *  images of its own, keeps one immediately preceding bot context comment visible above it. */
export function splitBotItemActivityBeforeLiveAsk(
  entries: readonly BotItemActivityEntry[],
  liveAsk: string | null
): { earlier: BotItemActivityEntry[]; recent: BotItemActivityEntry[] } {
  if (!liveAsk) {
    return { earlier: [], recent: [...entries] }
  }
  const liveIndex = entries.findIndex((entry) => entry.key === liveAsk)
  if (liveIndex <= 0) {
    return { earlier: [], recent: [...entries] }
  }
  const liveEntry = entries[liveIndex]!
  const prev = entries[liveIndex - 1]
  const hasOwnContext =
    liveEntry.kind === 'comment' &&
    (botItemQuestionShape(liveEntry.event.data).body.trim().length > 0 ||
      botItemCommentImages(liveEntry.event.data).length > 0)
  const keepPrevContext =
    liveEntry.kind === 'comment' &&
    !hasOwnContext &&
    prev?.kind === 'comment' &&
    prev.event.actor.kind !== 'owner' &&
    botItemQuestionShape(prev.event.data).decisions.length === 0
  const cut = keepPrevContext ? liveIndex - 1 : liveIndex
  return { earlier: entries.slice(0, cut), recent: entries.slice(cut) }
}

/** What a reply on its way quotes, as the host's copy of it will, so that one takes its place unmoved. */
export function botItemPendingReplyQuote(
  entries: readonly BotItemActivityEntry[],
  askId: string | undefined
): { eventId: string; text: string } | undefined {
  const ask = entries.find((entry) => entry.key === askId)
  const [only, ...more] =
    ask?.kind === 'comment' ? botItemQuestionShape(ask.event.data).decisions : []
  return ask && only && more.length === 0
    ? { eventId: ask.key, text: botItemQuestionLine(only.question) }
    : undefined
}

/** One-line fold summary for a resolved ask comment, or null when the comment should stay expanded. */
export function botItemFoldedAskSummary(
  entry: Extract<BotItemActivityEntry, { kind: 'comment' }>,
  { keepExpanded }: { keepExpanded: boolean }
): BotItemFoldedAskSummary | null {
  if (entry.waiting || keepExpanded) {
    return null
  }
  const shape = botItemQuestionShape(entry.event.data)
  if (shape.decisions.length === 0) {
    return null
  }
  const several = shape.decisions.length > 1
  const answers = entry.answers ?? []
  const byOrder = entry.byOrder
  let answeredCount = 0
  let leadIndex = -1
  let firstAnswer: string | null = null
  for (let index = 0; index < shape.decisions.length; index += 1) {
    const reply = several && byOrder?.[index] ? null : answers[index]
    const words = reply ? botItemAnswerWords(shape, index, reply.data) : null
    if (!words) {
      continue
    }
    answeredCount += 1
    if (leadIndex === -1) {
      leadIndex = index
      firstAnswer = words
    }
  }
  return {
    total: shape.decisions.length,
    answeredCount,
    question: botItemQuestionLine(shape.decisions[leadIndex === -1 ? 0 : leadIndex]!.question),
    answer: firstAnswer,
    ended: entry.ended ?? null
  }
}
