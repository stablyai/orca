// Lines of the waiting ask the owner skipped here: kept in chat's draft store beside the ask's held
// answers so a remount keeps them until Send closes them unanswered (the agent reads them as
// skipped), or a pick, the box's answer, or the folded line's Change takes the skip back.
import { useCallback, useMemo } from 'react'
import * as z from 'zod'
import { botRefKey, type BotRef } from '@/lib/bot-hosts'
import { BOTS_ITEM_COMMENT_SKIPPED_RUNTIME_CAPABILITY } from '../../../../../../shared/bot-runtime-capabilities'
import type { BotItemQuestionShape } from '../../../../../../shared/bots/items/bot-item-ask'
import type { BotItemPendingIntent } from '../../../../../../shared/bots/items/bot-item-pending-comments'
import { botItemQuestionLineRecords } from '../../../../../../shared/bots/items/bot-item-question-line-records'
import {
  readNativeChatDraftCache,
  writeNativeChatDraftCache
} from '@/store/native-chat/drafts/native-chat-draft-views'
import { useNativeChatDraft } from '../../../native-chat/drafts/use-native-chat-draft'
import { botHostTakes } from '../../hosts/bot-host-capability'

const skippedLines = botItemQuestionLineRecords<{ skipped: true }>({
  format: 1,
  line: () => z.object({ question: z.string(), skipped: z.literal(true) })
})

const NOT_COMPOSING = (): boolean => false

export function botItemSkippedLinesScope(bot: BotRef, uid: string, askId: string): string {
  return `bot-item-skipped:${botRefKey(bot)}:${uid}:${askId}`
}

/** An ask's skipped lines from the draft store: true where that question is marked skipped. */
export function readBotItemSkippedLines(shape: BotItemQuestionShape, stored: string): boolean[] {
  return skippedLines.read(shape, stored).map((line) => line !== null)
}

/** What the draft store keeps for an ask's skipped lines: empty when none is skipped. */
export function writeBotItemSkippedLines(
  shape: BotItemQuestionShape,
  skipped: readonly boolean[]
): string {
  return skippedLines.write(
    shape,
    skipped.map((on) => (on ? { skipped: true } : null))
  )
}

function updateBotItemSkippedLines(
  scopeKey: string,
  shape: BotItemQuestionShape,
  next: (skipped: boolean[]) => boolean[]
): void {
  const skipped = readBotItemSkippedLines(shape, readNativeChatDraftCache(scopeKey))
  const updated = next(skipped)
  // No line changed: the stored record stays as it is, lines of another shape's questions too.
  if (updated.every((on, at) => on === skipped[at])) {
    return
  }
  writeNativeChatDraftCache(scopeKey, writeBotItemSkippedLines(shape, updated))
}

/** The host has a send: each line it answered or closed as skipped leaves the ask's skipped store. */
export function botItemClearDeliveredSkippedLines(
  scopeKey: string,
  intent: BotItemPendingIntent,
  deliveredSkipped?: readonly number[]
): void {
  const cleared = deliveredSkipped?.length ? new Set(deliveredSkipped) : null
  updateBotItemSkippedLines(scopeKey, intent.shape, (skipped) =>
    skipped.map((on, at) => (intent.answers[at] || cleared?.has(at) ? false : on))
  )
}

export function useBotItemSkippedLines(
  bot: BotRef,
  uid: string,
  askId: string,
  shape: BotItemQuestionShape,
  lines: readonly number[],
  picks: readonly unknown[]
): {
  skipped: readonly number[]
  setSkipped: (index: number, on: boolean) => void
  /** A host that drops a send's skipped lines would leave them open: no Skip there. */
  canSkip: boolean
} {
  const scopeKey = botItemSkippedLinesScope(bot, uid, askId)
  const { draft } = useNativeChatDraft(scopeKey, NOT_COMPOSING)
  const canSkip = botHostTakes(bot, BOTS_ITEM_COMMENT_SKIPPED_RUNTIME_CAPABILITY)
  const stored = useMemo(() => readBotItemSkippedLines(shape, draft), [shape, draft])
  // A line answered meanwhile, or picked, is no longer skipped.
  const skipped = useMemo(
    () =>
      !askId || !canSkip
        ? []
        : stored.flatMap((on, index) =>
            on && lines.includes(index) && !picks[index] ? [index] : []
          ),
    [askId, canSkip, stored, lines, picks]
  )
  const setSkipped = useCallback(
    (index: number, on: boolean): void => {
      if (!askId || !shape.decisions[index]) {
        return
      }
      updateBotItemSkippedLines(scopeKey, shape, (previous) =>
        previous.map((was, at) => (at === index ? on : was))
      )
    },
    [askId, scopeKey, shape]
  )
  return { skipped, setSkipped, canSkip }
}
