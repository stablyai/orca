// Default folding for an item's Activity on mobile: answered asks fold to a one-line summary, and
// entries before an active waiting ask fold behind "Show N earlier" so the current question stays in focus.
import { botItemAnswerWords } from '../../../../src/shared/bots/bot-item-answer-lines'
import { botItemQuestionLine, botItemQuestionShape } from '../../../../src/shared/bots/bot-item-ask'
import type { BotItemActivityEntry } from '../../../../src/shared/bots/bot-item-activity'
import {
  DEFAULT_BOT_ITEM_INITIAL_SCROLL_POSITION,
  lastOwnerCommentIndex,
  type BotItemInitialScrollPosition
} from '../../../../src/shared/bots/bot-item-scroll-position'
import { botItemCommentImages } from '../../../../src/shared/bots/bot-items'
import type { BotItemAskEnd } from '../../../../src/shared/bots/bot-item-question-answers'

export type BotItemFoldedAskSummary = {
  total: number
  answeredCount: number
  question: string
  answer: string | null
  ended: BotItemAskEnd | null
}

/** Splits visible Activity entries around the active waiting ask. When the live ask has no body or
 *  images of its own, keeps one immediately preceding bot context comment visible above it.
 *  Under 'last-reply', never folds entries from the owner's last comment onward (or anything when
 *  the owner hasn't commented yet). */
export function splitBotItemActivityBeforeLiveAsk(
  entries: readonly BotItemActivityEntry[],
  liveAsk: string | null,
  initialScrollPosition: BotItemInitialScrollPosition = DEFAULT_BOT_ITEM_INITIAL_SCROLL_POSITION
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
  let cut = keepPrevContext ? liveIndex - 1 : liveIndex
  if (initialScrollPosition === 'last-reply') {
    const ownerIndex = lastOwnerCommentIndex(entries)
    if (ownerIndex === -1) {
      return { earlier: [], recent: [...entries] }
    }
    cut = Math.min(cut, ownerIndex)
  }
  return { earlier: entries.slice(0, cut), recent: entries.slice(cut) }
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
