// Each question keeps its uncommitted checks and Other… text together, across remounts and reassignment.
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

// Older drafts omit labels and inherit the held pick. An empty list explicitly unchecks it.
export type BotItemOtherDraft = { words: string; labels?: string[] }
type Drafts = (BotItemOtherDraft | null)[]
export type BotItemOtherDraftEdit = (line: BotItemOtherDraft | null) => BotItemOtherDraft | null

const draftLines = botItemQuestionLineRecords<BotItemOtherDraft>({
  format: 1,
  line: () =>
    z.object({ question: z.string(), words: z.string(), labels: z.array(z.string()).optional() })
})

const NOT_COMPOSING = (): boolean => false

export function readBotItemOtherDrafts(shape: BotItemQuestionShape, stored: string): Drafts {
  return draftLines
    .read(shape, stored)
    .map((line) => line && { words: line.words, labels: line.labels })
}

export const writeBotItemOtherDrafts = draftLines.write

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

function botItemDraftChecks(
  decision: BotItemDecision,
  pick?: BotItemHeldAnswer | null,
  draft?: BotItemOtherDraft | null
): ReadonlySet<string> {
  return draft?.labels
    ? new Set(draft.labels)
    : botItemSplitMultiAnswer(decision.replies, pick?.words ?? '').labels
}

export function botItemOtherDraftFields(
  decision: BotItemDecision,
  pick: BotItemHeldAnswer | null,
  draft: BotItemOtherDraft | null,
  change: (edit: BotItemOtherDraftEdit) => void
) {
  const checks = (line: BotItemOtherDraft | null) => botItemDraftChecks(decision, pick, line)
  const multi = (words: string, checked: ReadonlySet<string>) =>
    words || checked.size || pick ? { words, labels: [...checked] } : null
  return {
    other: draft?.words ?? '',
    checked: decision.multi ? checks(draft) : undefined,
    onCheckedChange: (update: (previous: ReadonlySet<string>) => ReadonlySet<string>) =>
      change((line) => multi(line?.words ?? '', update(checks(line)))),
    onOtherChange: (words: string) =>
      change((line) => (decision.multi ? multi(words, checks(line)) : words ? { words } : null))
  }
}

/** Keep the original answer and its attachments until an edit supersedes it. */
export function botItemDraftAnswer(
  decision: BotItemDecision,
  pick: BotItemHeldAnswer | null,
  draft: BotItemOtherDraft | null
): BotItemHeldAnswer | null {
  if (!draft || (!draft.labels && !draft.words.trim())) {
    return pick
  }
  let words = draft.words
  if (decision.multi) {
    const labels = botItemPicksText(decision.replies, botItemDraftChecks(decision, pick, draft))
    words = [labels, words].filter(Boolean).join(', ')
  }
  if (words === pick?.words) {
    return pick
  }
  return words.trim() ? { words, images: [], skills: [] } : null
}

export function botItemOtherDraftsScope(bot: BotRef, uid: string, askId: string): string {
  return `bot-item-other:${botRefKey(bot)}:${uid}:${askId}`
}

function updateBotItemOtherDrafts(
  scopeKey: string,
  shape: BotItemQuestionShape,
  next: (drafts: Drafts) => Drafts
): void {
  const drafts = readBotItemOtherDrafts(shape, readNativeChatDraftCache(scopeKey))
  const updated = next(drafts)
  // No line changed: the stored record stays as it is, lines of another shape's questions too.
  if (updated.every((line, at) => line === drafts[at])) {
    return
  }
  writeNativeChatDraftCache(scopeKey, writeBotItemOtherDrafts(shape, updated))
}

export function useBotItemOtherDrafts(scopeKey: string, shape: BotItemQuestionShape) {
  const { draft } = useNativeChatDraft(scopeKey, NOT_COMPOSING)
  const drafts = useMemo(() => readBotItemOtherDrafts(shape, draft), [shape, draft])
  const setDraft = useCallback(
    (index: number, edit: BotItemOtherDraftEdit | null) =>
      updateBotItemOtherDrafts(scopeKey, shape, (previous) =>
        previous.map((line, at) => (at === index ? (edit?.(line) ?? null) : line))
      ),
    [scopeKey, shape]
  )
  const clear = useCallback(
    (handed: readonly (BotItemOtherDraft | null)[]) =>
      updateBotItemOtherDrafts(scopeKey, shape, (previous) =>
        previous.map((line, at) =>
          line && JSON.stringify(line) === JSON.stringify(handed[at]) ? null : line
        )
      ),
    [scopeKey, shape]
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
        pick !== null && botItemDraftAnswer(shape.decisions[at]!, pick, drafts[at] ?? null) !== pick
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
      drafts.map((line, at) => (at === index ? null : line))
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
    drafts.map((line, at) => (intent.answers[at] ? null : line))
  )
}
