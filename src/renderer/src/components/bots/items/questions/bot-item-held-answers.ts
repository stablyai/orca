// An ask's answers held on this device, in chat's draft store so a reload keeps them: picked or typed
// on its card, until the host has the comment that sent them. What a held answer is, and how it is
// stored, is the shared model's (src/shared/bots/items/bot-item-held-answers).
import { useCallback, useEffect, useMemo } from 'react'
import type { BotRef } from '@/lib/bot-hosts'
import type { Translate } from '@/i18n/use-translate'
import { createNonSecureContextUuid } from '#shared/identifiers/non-secure-context-uuid'
import type { BotItemQuestionShape } from '#shared/bots/items/bot-item-ask'
import {
  botItemHeldAnswersAfterDelivery,
  readBotItemHeldAnswers,
  writeBotItemHeldAnswers,
  type BotItemHeldAnswer,
  type BotItemHeldAnswers,
  type BotItemHeldAnswersLimit
} from '#shared/bots/items/bot-item-held-answers'
import type { BotItemPendingIntent } from '#shared/bots/items/bot-item-pending-comments'
import { useNativeChatDraft } from '../../../native-chat/drafts/use-native-chat-draft'
import {
  addRestoredNativeChatDraftImages,
  holdNativeChatStagedInput,
  moveNativeChatStagedFiles,
  noteRestoredNativeChatHeldImages,
  type NativeChatStagedInput
} from '@/store/native-chat/drafts/native-chat-draft-attachment-staging'
import {
  readNativeChatDraftCache,
  writeNativeChatDraftCache
} from '@/store/native-chat/drafts/native-chat-draft-views'
import { returnMessageToComposer } from '@/lib/agent-session/messaging/structured-delivery/structured-agent-session-message-hand-back'

const NOT_COMPOSING = (): boolean => false
const heldStagedInputsByBox = new Map<string, Map<string, NativeChatStagedInput>>()

/** Not by bot, as the ask's other drafts: they stay with the item when it goes to another one. */
export function botItemHeldAnswersScope(bot: BotRef, itemUid: string, askId: string): string {
  return `bot-item-answers:${bot.hostId}:${itemUid}:${askId}`
}

function heldStagedInput(answers: BotItemHeldAnswers): NativeChatStagedInput {
  return {
    text: answers.flatMap((answer) => (answer?.words ? [answer.words] : [])).join('\n'),
    attachments: answers.flatMap((answer) => (answer?.images ?? []).map((path) => ({ path })))
  }
}

/** The files of held answers stay with the box that took them, which is another bot's once the item has moved. */
function takeHeldFilesAlong(boxScope: string, scopeKey: string): void {
  for (const [box, byAsk] of heldStagedInputsByBox) {
    if (box !== boxScope && byAsk.has(scopeKey)) {
      moveNativeChatStagedFiles(box, boxScope)
      heldStagedInputsByBox.delete(box)
      heldStagedInputsByBox.set(
        boxScope,
        new Map([...(heldStagedInputsByBox.get(boxScope) ?? []), ...byAsk])
      )
    }
  }
}

function syncHeldStagedInput(
  boxScope: string,
  scopeKey: string,
  answers: BotItemHeldAnswers
): void {
  takeHeldFilesAlong(boxScope, scopeKey)
  const input = heldStagedInput(answers)
  let byAsk = heldStagedInputsByBox.get(boxScope)
  if (!input.text && !input.attachments?.length) {
    byAsk?.delete(scopeKey)
    if (byAsk && byAsk.size === 0) {
      heldStagedInputsByBox.delete(boxScope)
      byAsk = undefined
    }
  } else {
    if (!byAsk) {
      byAsk = new Map()
      heldStagedInputsByBox.set(boxScope, byAsk)
    }
    byAsk.set(scopeKey, input)
  }
  const combined: NativeChatStagedInput = byAsk
    ? {
        text: [...byAsk.values()].flatMap((entry) => (entry.text ? [entry.text] : [])).join('\n'),
        attachments: [...byAsk.values()].flatMap((entry) => entry.attachments ?? [])
      }
    : { text: '', attachments: [] }
  holdNativeChatStagedInput(boxScope, combined)
  noteRestoredNativeChatHeldImages(boxScope, combined.attachments)
}

/** An ask's answers held on this device, per question line. */
export function useBotItemHeldAnswers(
  scopeKey: string,
  shape: BotItemQuestionShape,
  boxScope?: string
): { held: (BotItemHeldAnswer | null)[]; hold: (answers: BotItemHeldAnswers) => void } {
  const { draft, setDraft } = useNativeChatDraft(scopeKey, NOT_COMPOSING)
  const held = useMemo(() => readBotItemHeldAnswers(shape, draft), [shape, draft])
  const hold = useCallback(
    (answers: BotItemHeldAnswers) => {
      if (boxScope) {
        syncHeldStagedInput(boxScope, scopeKey, answers)
      }
      setDraft(writeBotItemHeldAnswers(shape, answers))
    },
    [boxScope, scopeKey, setDraft, shape]
  )
  useEffect(() => {
    if (boxScope) {
      syncHeldStagedInput(boxScope, scopeKey, held)
    }
  }, [boxScope, scopeKey, held])
  return { held, hold }
}

/** The host has a send (or may: one discarded after it may have arrived): each answer it sent leaves
 *  the ask's held answers, where that question still holds what was sent. */
export function botItemClearDeliveredAnswers(
  scopeKey: string,
  intent: BotItemPendingIntent,
  boxScope?: string
): void {
  const nextDraft = botItemHeldAnswersAfterDelivery(readNativeChatDraftCache(scopeKey), intent)
  writeNativeChatDraftCache(scopeKey, nextDraft)
  const remaining = readBotItemHeldAnswers(intent.shape, nextDraft)
  if (boxScope) {
    syncHeldStagedInput(boxScope, scopeKey, remaining)
    return
  }
  for (const scope of heldStagedInputsByBox.keys()) {
    if (heldStagedInputsByBox.get(scope)?.has(scopeKey)) {
      syncHeldStagedInput(scope, scopeKey, remaining)
    }
  }
}

/** A held answer back in a comment box's draft (`boxScope`), after its words, as chat hands back a
 *  message it didn't send: its [Image #N] become chips of its images again, its skills pills. True
 *  once the draft is saved: only then may the held copy go, or a reload could lose the answer. */
export function returnBotItemHeldAnswer(
  boxScope: string,
  { words, images, skills }: BotItemHeldAnswer
): boolean {
  const returned = returnMessageToComposer(
    boxScope,
    `held-${createNonSecureContextUuid()}`,
    [
      { type: 'text', text: words },
      ...images.map((path) => ({ type: 'image-ref' as const, path }))
    ],
    undefined,
    undefined,
    [...skills]
  )
  if (returned && images.length > 0) {
    addRestoredNativeChatDraftImages(boxScope, images)
  }
  return returned
}

/** Why an answer was kept back: the held answers with it would pass one comment's limit. */
export function botItemHeldAnswersLimitNotice(
  t: Translate,
  { kind, max, alone }: BotItemHeldAnswersLimit
): string {
  if (kind === 'text' && alone) {
    return t(
      'bots.items.commentTextLimit',
      'A comment takes up to {{max}} characters. Shorten it and try again.',
      { max }
    )
  }
  if (kind === 'text') {
    return t(
      'bots.items.ask.heldTextLimit',
      'Your answers go as one comment, which takes up to {{max}} characters. Shorten an answer and try again.',
      { max }
    )
  }
  return kind === 'images'
    ? t(
        'bots.items.ask.heldImagesLimit',
        'Your answers go as one comment, which takes up to {{max}} images. Send the answers held so far first, or remove some.',
        { max }
      )
    : t(
        'bots.items.ask.heldSkillsLimit',
        'Your answers go as one comment, which takes up to {{max}} skills. Send the answers held so far first, or remove some.',
        { max }
      )
}
