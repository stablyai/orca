// An ask's Other… words, typed and not sent, per question line: kept in chat's draft store as one
// string beside the ask's held answers, so a remount hands them back rather than dropping them with
// the card, and a closed ask can show them as unsent. Words edited past the held answer Change put
// there are the line's newer answer.
import { useCallback, useMemo, useState } from 'react'
import * as z from 'zod'
import { botRefKey, type BotRef } from '@/lib/bot-hosts'
import {
  botItemPicksText,
  botItemSplitMultiAnswer,
  type BotItemDecision,
  type BotItemQuestionShape
} from '../../../../../shared/bots/bot-item-ask'
import {
  botItemHeldAnswerIsReply,
  type BotItemHeldAnswer
} from '../../../../../shared/bots/bot-item-held-answers'
import type { BotItemPendingIntent } from '../../../../../shared/bots/bot-item-pending-comments'
import { botItemQuestionLineRecords } from '../../../../../shared/bots/bot-item-question-line-records'
import { useNativeChatDraft } from '../../native-chat/drafts/use-native-chat-draft'
import {
  readNativeChatDraftCache,
  writeNativeChatDraftCache
} from '../../native-chat/drafts/native-chat-draft-views'

const draftLines = botItemQuestionLineRecords<{ words: string }>({
  format: 1,
  line: () => z.object({ question: z.string(), words: z.string() })
})

const NOT_COMPOSING = (): boolean => false

/** An ask's Other… drafts, per question line, from what the draft store keeps: '' where none. */
export function readBotItemOtherDrafts(shape: BotItemQuestionShape, stored: string): string[] {
  return draftLines.read(shape, stored).map((line) => line?.words ?? '')
}

/** What the draft store keeps for an ask's Other… fields, words as typed: empty when every line is. */
export function writeBotItemOtherDrafts(
  shape: BotItemQuestionShape,
  drafts: readonly string[]
): string {
  return draftLines.write(
    shape,
    drafts.map((words) => (words ? { words } : null))
  )
}

/** The Other… words Change puts on a line for its held pick: a pick-several's words past its checked
 *  options, typed words whole, a quick reply none. */
export function botItemOtherSeed(decision: BotItemDecision, pick: BotItemHeldAnswer): string {
  if (decision.multi) {
    return botItemSplitMultiAnswer(decision.replies, pick.words).other
  }
  return decision.replies.some((reply) => botItemHeldAnswerIsReply(pick, reply.label))
    ? ''
    : pick.words
}

/** A picked line's answer once its Other… words differ from what Change put there: they are newer
 *  than the pick. Null while they are the pick's own, or blank. */
export function botItemOtherDraftEdit(
  decision: BotItemDecision,
  pick: BotItemHeldAnswer,
  draft: string
): string | null {
  if (!draft.trim() || draft === botItemOtherSeed(decision, pick)) {
    return null
  }
  return decision.multi
    ? botItemPicksText(
        decision.replies,
        botItemSplitMultiAnswer(decision.replies, pick.words).labels,
        draft
      )
    : draft
}

export function botItemOtherDraftsScope(bot: BotRef, uid: string, askId: string): string {
  return `bot-item-other:${botRefKey(bot)}:${uid}:${askId}`
}

function updateBotItemOtherDrafts(
  scopeKey: string,
  shape: BotItemQuestionShape,
  next: (drafts: string[]) => string[]
): void {
  const drafts = readBotItemOtherDrafts(shape, readNativeChatDraftCache(scopeKey))
  const updated = next(drafts)
  // No line changed: the stored record stays as it is, lines of another shape's questions too.
  if (updated.every((words, at) => words === drafts[at])) {
    return
  }
  writeNativeChatDraftCache(scopeKey, writeBotItemOtherDrafts(shape, updated))
}

/** One ask's Other… drafts, per question line, written as the owner types. `clear`: blanks, in one
 *  write, each line whose stored words are still the ones given for it. */
export function useBotItemOtherDrafts(
  scopeKey: string,
  shape: BotItemQuestionShape
): {
  drafts: string[]
  setDraft: (index: number, words: string) => void
  clear: (handed: readonly (string | null)[]) => void
} {
  const { draft } = useNativeChatDraft(scopeKey, NOT_COMPOSING)
  const drafts = useMemo(() => readBotItemOtherDrafts(shape, draft), [shape, draft])
  const update = useCallback(
    (next: (drafts: string[]) => string[]) => updateBotItemOtherDrafts(scopeKey, shape, next),
    [scopeKey, shape]
  )
  const setDraft = useCallback(
    (index: number, words: string) =>
      update((previous) => previous.map((line, at) => (at === index ? words : line))),
    [update]
  )
  const clear = useCallback(
    (handed: readonly (string | null)[]) =>
      update((previous) => previous.map((line, at) => (line && line === handed[at] ? '' : line))),
    [update]
  )
  return { drafts, setDraft, clear }
}

/** The picked line open to change: the one Change reopened. On mount or a new ask, a line whose
 *  stored Other… words were edited past its pick starts reopened, so it stays open to them past a
 *  remount; after that only Change, a pick or `settle` moves it, never the words typed. `settle`: a
 *  line took a new answer, so it is no longer reopened and its Other… words are gone with its old one. */
export function useBotItemReopenedLine(
  bot: BotRef,
  item: { uid: string },
  askId: string,
  shape: BotItemQuestionShape,
  picks: readonly (BotItemHeldAnswer | null)[]
): [
  reopened: number | null,
  setReopenedAt: (reopened: { askId: string; index: number } | null) => void,
  settle: (index: number) => void
] {
  const scopeKey = botItemOtherDraftsScope(bot, item.uid, askId)
  const editedLine = (): { askId: string; index: number } | null => {
    const drafts = readBotItemOtherDrafts(shape, readNativeChatDraftCache(scopeKey))
    const index = picks.findIndex(
      (pick, at) =>
        pick !== null &&
        botItemOtherDraftEdit(shape.decisions[at]!, pick, drafts[at] ?? '') !== null
    )
    return index === -1 ? null : { askId, index }
  }
  const [reopenedAt, setReopenedAt] = useState(editedLine)
  const [latchedScope, setLatchedScope] = useState(scopeKey)
  if (latchedScope !== scopeKey) {
    setLatchedScope(scopeKey)
    setReopenedAt(editedLine())
  }
  const reopened = reopenedAt?.askId === askId && picks[reopenedAt.index] ? reopenedAt.index : null
  const settle = (index: number): void => {
    if (index === reopened) {
      setReopenedAt(null)
    }
    updateBotItemOtherDrafts(scopeKey, shape, (drafts) =>
      drafts.map((words, at) => (at === index ? '' : words))
    )
  }
  return [reopened, setReopenedAt, settle]
}

/** The host has a send: the lines it answered drop their Other… words, so the ask's record goes once
 *  none is left rather than staying hidden under the answer. */
export function botItemClearDeliveredOtherDrafts(
  scopeKey: string,
  intent: BotItemPendingIntent
): void {
  updateBotItemOtherDrafts(scopeKey, intent.shape, (drafts) =>
    drafts.map((words, at) => (intent.answers[at] ? '' : words))
  )
}
