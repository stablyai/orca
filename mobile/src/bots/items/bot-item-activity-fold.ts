// Default folding for an item's Activity on mobile: answered asks fold to a one-line summary, and
// entries before an active waiting ask fold behind "Show N earlier" so the current question stays in focus.
import { botItemAnswerWords } from '../../../../src/shared/bots/items/bot-item-answer-lines'
import {
  botItemQuestionLine,
  botItemQuestionShape
} from '../../../../src/shared/bots/items/bot-item-ask'
import type { BotItemActivityEntry } from '../../../../src/shared/bots/items/bot-item-activity'
import {
  DEFAULT_BOT_ITEM_INITIAL_SCROLL_POSITION,
  resolveBotItemLastReplyView,
  type BotItemInitialScrollPosition,
  type BotItemScrollViewer
} from '../../../../src/shared/bots/bot-item-scroll-position'
import { botItemCommentImages } from '../../../../src/shared/bots/items/bot-items'
import type { BotItemAskEnd } from '../../../../src/shared/bots/items/bot-item-question-answers'

export type BotItemFoldedAskSummary = {
  total: number
  answeredCount: number
  question: string
  answer: string | null
  ended: BotItemAskEnd | null
}

/** Splits visible Activity entries around the active waiting ask under 'bottom', or around the
 *  viewer's last reply under 'last-reply' (even when no ask is waiting). */
export function splitBotItemActivityBeforeLiveAsk(
  entries: readonly BotItemActivityEntry[],
  liveAsk: string | null,
  initialScrollPosition: BotItemInitialScrollPosition = DEFAULT_BOT_ITEM_INITIAL_SCROLL_POSITION,
  viewer?: BotItemScrollViewer
): { earlier: BotItemActivityEntry[]; recent: BotItemActivityEntry[] } {
  if (initialScrollPosition === 'last-reply') {
    const { foldCutIndex } = resolveBotItemLastReplyView(entries, 'last-reply', viewer)
    return { earlier: entries.slice(0, foldCutIndex), recent: entries.slice(foldCutIndex) }
  }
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

export type MobileActivityFoldVisit =
  | { kind: 'pending' }
  | { kind: 'open'; expandBoundaryKey: string | null }
  | { kind: 'before-ask'; askId: string }
  | { kind: 'before-entry'; boundaryKey: string; expandBoundaryKey: string | null }

/** Resolves the next mobile fold latch and split from pre-fold visible entries. */
export function resolveMobileActivityFold({
  entries,
  liveAsk,
  initialScrollPosition,
  initialScrollPositionReady,
  waitingLoading,
  readerMoved = false,
  viewer,
  foldVisit
}: {
  entries: readonly BotItemActivityEntry[]
  liveAsk: string | null
  initialScrollPosition: BotItemInitialScrollPosition
  initialScrollPositionReady: boolean
  waitingLoading: boolean
  readerMoved?: boolean
  viewer?: BotItemScrollViewer
  foldVisit: MobileActivityFoldVisit
}) {
  const lastReplyView = resolveBotItemLastReplyView(entries, initialScrollPosition, viewer)
  const defaultSplit = splitBotItemActivityBeforeLiveAsk(
    entries,
    liveAsk,
    initialScrollPosition,
    viewer
  )
  let nextFold: MobileActivityFoldVisit = foldVisit
  if (foldVisit.kind === 'open') {
    nextFold = foldVisit
  } else if (foldVisit.kind === 'before-ask') {
    nextFold = liveAsk !== foldVisit.askId ? { kind: 'open', expandBoundaryKey: null } : foldVisit
  } else if (foldVisit.kind === 'before-entry') {
    // Keep the fold latched across liveAsk clearing or new replies during this visit.
    nextFold =
      initialScrollPosition === 'last-reply'
        ? foldVisit
        : { kind: 'open', expandBoundaryKey: foldVisit.expandBoundaryKey }
  } else if (readerMoved) {
    // Never collapse activity after the reader has already scrolled or jumped during this visit.
    nextFold = { kind: 'open', expandBoundaryKey: null }
  } else if (initialScrollPositionReady && entries.length > 0 && !waitingLoading) {
    if (initialScrollPosition === 'last-reply') {
      const boundaryEntry = entries[lastReplyView.foldCutIndex]
      const expandEntry =
        lastReplyView.expandFromIndex !== null ? entries[lastReplyView.expandFromIndex] : undefined
      const expandBoundaryKey = expandEntry?.key ?? null
      nextFold =
        lastReplyView.foldCutIndex > 0 && boundaryEntry
          ? { kind: 'before-entry', boundaryKey: boundaryEntry.key, expandBoundaryKey }
          : { kind: 'open', expandBoundaryKey }
    } else {
      nextFold =
        liveAsk !== null && defaultSplit.earlier.length > 0
          ? { kind: 'before-ask', askId: liveAsk }
          : { kind: 'open', expandBoundaryKey: null }
    }
  }
  const latchedBoundaryIndex =
    nextFold.kind === 'before-entry'
      ? entries.findIndex((entry) => entry.key === nextFold.boundaryKey)
      : -1
  const split =
    nextFold.kind === 'before-entry'
      ? latchedBoundaryIndex > 0
        ? {
            earlier: entries.slice(0, latchedBoundaryIndex),
            recent: entries.slice(latchedBoundaryIndex)
          }
        : { earlier: [], recent: [...entries] }
      : defaultSplit
  const expandFromIndex = (() => {
    if (nextFold.kind === 'open' || nextFold.kind === 'before-entry') {
      if (nextFold.expandBoundaryKey === null) {
        return lastReplyView.expandFromIndex
      }
      return Math.max(
        entries.findIndex((entry) => entry.key === nextFold.expandBoundaryKey),
        0
      )
    }
    return lastReplyView.expandFromIndex
  })()
  return {
    lastReplyView,
    nextFold,
    earlier: split.earlier,
    recent: split.recent,
    expandFromIndex
  }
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
