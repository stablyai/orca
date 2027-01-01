// An ask's unsent answer drafts, per question line: the Other… words and the checked options of a
// pick-several question, kept in chat's draft store as one string beside the ask's held answers, so
// a remount hands them back rather than dropping them with the card, and a closed ask can show them
// as unsent. Drafts edited past the held answer Change put there are the line's newer answer.
import { useCallback, useMemo, useState } from 'react'
import * as z from 'zod'
import { botRefKey, type BotRef } from '@/lib/bot-hosts'
import {
  botItemPicksText,
  botItemSplitMultiAnswer,
  type BotItemDecision,
  type BotItemQuestionShape
} from '#shared/bots/items/bot-item-ask'
import {
  botItemHeldAnswerIsReply,
  type BotItemHeldAnswer
} from '#shared/bots/items/bot-item-held-answers'
import type { BotItemPendingIntent } from '#shared/bots/items/bot-item-pending-comments'
import { botItemQuestionLineRecords } from '#shared/bots/items/bot-item-question-line-records'
import { useNativeChatDraft } from '../../../native-chat/drafts/use-native-chat-draft'
import {
  readNativeChatDraftCache,
  writeNativeChatDraftCache
} from '@/store/native-chat/drafts/native-chat-draft-views'

type BotItemLineDraft = { words: string; checked?: string[] }

const draftLines = botItemQuestionLineRecords<BotItemLineDraft>({
  format: 1,
  line: () =>
    z.object({ question: z.string(), words: z.string(), checked: z.array(z.string()).optional() })
})

const NOT_COMPOSING = (): boolean => false

/** An ask's drafts, per question line, from what the draft store keeps: no words where none. */
function readBotItemLineDrafts(shape: BotItemQuestionShape, stored: string): BotItemLineDraft[] {
  return draftLines
    .read(shape, stored)
    .map((line) => ({ words: line?.words ?? '', checked: line?.checked }))
}

/** What the draft store keeps for an ask's drafts: empty when no line has words or checks. */
function writeBotItemLineDrafts(
  shape: BotItemQuestionShape,
  lines: readonly BotItemLineDraft[]
): string {
  return draftLines.write(
    shape,
    lines.map((line) => (line.words || line.checked ? line : null))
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
function botItemOtherDraftEdit(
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

function updateBotItemLineDrafts(
  scopeKey: string,
  shape: BotItemQuestionShape,
  next: (line: BotItemLineDraft, index: number) => BotItemLineDraft
): void {
  const lines = readBotItemLineDrafts(shape, readNativeChatDraftCache(scopeKey))
  const updated = lines.map(next)
  // No line changed: the stored record stays as it is, lines of another shape's questions too.
  if (updated.every((line, at) => line === lines[at])) {
    return
  }
  writeNativeChatDraftCache(scopeKey, writeBotItemLineDrafts(shape, updated))
}

/** A line whose answer is gone elsewhere: both its drafts go. */
const droppedLine = (line: BotItemLineDraft): BotItemLineDraft =>
  line.words || line.checked ? { words: '' } : line

export function dropBotItemLineDraft(
  scopeKey: string,
  shape: BotItemQuestionShape,
  index: number
): void {
  updateBotItemLineDrafts(scopeKey, shape, (line, at) => (at === index ? droppedLine(line) : line))
}

/** One ask's drafts, per question line, written as the owner types and checks. `dropLine`: both of a
 *  line's drafts go, in one write. `clear`: drops, in one write, each line whose stored words are
 *  still the ones given for it, its checked options with them. */
export function useBotItemLineDrafts(
  scopeKey: string,
  shape: BotItemQuestionShape
): {
  drafts: string[]
  /** Per line, the checked options; undefined where the owner has not touched them. */
  checks: (ReadonlySet<string> | undefined)[]
  setDraft: (index: number, words: string) => void
  setChecks: (
    index: number,
    next: (previous: ReadonlySet<string> | undefined) => ReadonlySet<string> | undefined
  ) => void
  dropLine: (index: number) => void
  clear: (handed: readonly (string | null)[]) => void
} {
  const { draft } = useNativeChatDraft(scopeKey, NOT_COMPOSING)
  const lines = useMemo(() => readBotItemLineDrafts(shape, draft), [shape, draft])
  const drafts = useMemo(() => lines.map((line) => line.words), [lines])
  const checks = useMemo(
    () => lines.map((line) => (line.checked ? new Set(line.checked) : undefined)),
    [lines]
  )
  const setDraft = useCallback(
    (index: number, words: string) =>
      updateBotItemLineDrafts(scopeKey, shape, (line, at) =>
        at === index && line.words !== words ? { ...line, words } : line
      ),
    [scopeKey, shape]
  )
  const setChecks = useCallback(
    (
      index: number,
      next: (previous: ReadonlySet<string> | undefined) => ReadonlySet<string> | undefined
    ) =>
      updateBotItemLineDrafts(scopeKey, shape, (line, at) => {
        if (at !== index) {
          return line
        }
        const checked = next(line.checked ? new Set(line.checked) : undefined)
        if (checked) {
          return { words: line.words, checked: [...checked] }
        }
        return line.checked ? { words: line.words } : line
      }),
    [scopeKey, shape]
  )
  const dropLine = useCallback(
    (index: number) => dropBotItemLineDraft(scopeKey, shape, index),
    [scopeKey, shape]
  )
  const clear = useCallback(
    (handed: readonly (string | null)[]) =>
      updateBotItemLineDrafts(scopeKey, shape, (line, at) =>
        line.words === handed[at] ? droppedLine(line) : line
      ),
    [scopeKey, shape]
  )
  return { drafts, checks, setDraft, setChecks, dropLine, clear }
}

/** Whether a pick-several's checked options differ from the ones its pick names. */
function botItemChecksEdited(
  decision: BotItemDecision,
  pick: BotItemHeldAnswer,
  checked: ReadonlySet<string>
): boolean {
  if (!decision.multi) {
    return false
  }
  const { labels } = botItemSplitMultiAnswer(decision.replies, pick.words)
  return checked.size !== labels.size || [...checked].some((label) => !labels.has(label))
}

/** Whether a held line's drafts differ from what Change put there: its Other… words, or a
 *  pick-several's checked options, are newer than the pick. */
function botItemLineDraftEdited(
  decision: BotItemDecision,
  pick: BotItemHeldAnswer,
  words: string,
  checked: ReadonlySet<string> | undefined
): boolean {
  return (
    (checked !== undefined && botItemChecksEdited(decision, pick, checked)) ||
    botItemOtherDraftEdit(decision, pick, words) !== null
  )
}

/** A held line's answer once its drafts are edited past its pick. Null while they are the pick's
 *  own, or leave nothing. */
export function botItemLineDraftEdit(
  decision: BotItemDecision,
  pick: BotItemHeldAnswer,
  words: string,
  checked: ReadonlySet<string> | undefined
): string | null {
  if (!botItemLineDraftEdited(decision, pick, words, checked)) {
    return null
  }
  return decision.multi && checked
    ? botItemPicksText(decision.replies, checked, words) || null
    : botItemOtherDraftEdit(decision, pick, words)
}

/** A comment that answers a line, after what the line's card shows unsent: its checked options and
 *  Other… words. Of a held line, only what was edited past its pick. */
export function botItemCommentWithLineDraft(
  scopeKey: string,
  shape: BotItemQuestionShape,
  index: number,
  pick: BotItemHeldAnswer | null,
  comment: string
): string {
  const decision = shape.decisions[index]
  const line = readBotItemLineDrafts(shape, readNativeChatDraftCache(scopeKey))[index]
  if (!decision || !line) {
    return comment
  }
  const { words } = line
  const checked = line.checked && new Set(line.checked)
  const unsent = pick
    ? botItemLineDraftEdit(decision, pick, words, checked)
    : botItemPicksText(decision.replies, checked ?? new Set(), words)
  return [unsent, comment].filter(Boolean).join(', ')
}

/** The picked line open to change: the one Change reopened. On mount or a new ask, a line whose
 *  stored Other… words or checks were edited past its pick starts reopened, so it stays open to them
 *  past a remount; after that only Change, a pick or `settle` moves it, never an edit. `settle`: a
 *  line took a new answer, so it is no longer reopened and its drafts are gone with its old one. */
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
    const lines = readBotItemLineDrafts(shape, readNativeChatDraftCache(scopeKey))
    const index = picks.findIndex((pick, at) => {
      if (pick === null) {
        return false
      }
      const { words, checked } = lines[at]!
      return botItemLineDraftEdited(shape.decisions[at]!, pick, words, checked && new Set(checked))
    })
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
    dropBotItemLineDraft(scopeKey, shape, index)
  }
  return [reopened, setReopenedAt, settle]
}

/** The host has a send: the lines it answered drop their drafts, so the ask's record goes once
 *  none is left rather than staying hidden under the answer. */
export function botItemClearDeliveredLineDrafts(
  scopeKey: string,
  intent: BotItemPendingIntent
): void {
  updateBotItemLineDrafts(scopeKey, intent.shape, (line, at) =>
    intent.answers[at] ? droppedLine(line) : line
  )
}
