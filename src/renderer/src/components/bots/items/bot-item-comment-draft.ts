// An item's comment box draft, kept in chat's draft store so it outlives the box.
import { useCallback, useSyncExternalStore } from 'react'
import { botRefKey, type BotRef } from '@/lib/bot-hosts'
import {
  readNativeChatComposerDraft,
  subscribeToNativeChatComposerDraft
} from '../../native-chat/drafts/native-chat-composer-draft-store'
import {
  readNativeChatDraftCache,
  writeNativeChatDraftCache
} from '../../native-chat/drafts/native-chat-draft-views'
import {
  putBackBotItemReplyTarget,
  type BotItemReplyTargetStore
} from '../../../../../shared/bots/bot-item-reply-target'
import { botItemAnswerWords } from '../../../../../shared/bots/bot-item-answer-lines'
import type { BotItemQuestionShape } from '../../../../../shared/bots/bot-item-ask'
import {
  readBotItemPendingComments,
  type BotItemPendingComment,
  type BotItemPendingIntent
} from '../../../../../shared/bots/bot-item-pending-comments'
import { BOTS_ITEM_COMMENT_QUESTION_ID_RUNTIME_CAPABILITY } from '../../../../../shared/bot-runtime-capabilities'
import {
  botItemHostWaitingAsk,
  type BotItemWaitingLine
} from '../../../../../shared/bots/bot-item-question-answers'
import {
  parseBotItemEventId,
  type BotItem,
  type BotItemEvent
} from '../../../../../shared/bots/bot-items'
import { botHostTakes } from '../bot-host-capability'

const NO_ASK: BotItemQuestionShape = { body: '', decisions: [] }

export function botItemDraftReplyIntent(
  questionId: string | undefined,
  asked: { askId: string; shape: BotItemQuestionShape } | null,
  text: string,
  recovered = false
): BotItemPendingIntent | undefined {
  if (questionId !== undefined) {
    const shape = asked?.shape ?? NO_ASK
    return {
      askId: asked?.askId ?? questionId,
      shape,
      answers: shape.decisions.map((_, index) => botItemAnswerWords(shape, index, { text })),
      ...(recovered ? { recovered: true } : {})
    }
  }
  return undefined
}

export function botItemCommentDraftScope(bot: BotRef, uid: string): string {
  return `bot-item-comment:${botRefKey(bot)}:${uid}`
}

export function botItemPendingCommentKey(bot: BotRef, uid: string): string {
  return `${botRefKey(bot)}\0${uid}`
}

export function botItemCommentDraftIsEmpty(scope: string): boolean {
  return botItemCommentDraftState(scope) === 'empty'
}

export function botItemCommentDraftState(scope: string): string {
  const draft = readNativeChatComposerDraft(scope)
  return (
    draft.recoveredBotItemReplyTo ?? (draft.text.trim() || draft.images.length ? 'busy' : 'empty')
  )
}

export function useBotItemCommentDraftState(scope: string): string {
  const subscribe = useCallback(
    (listener: () => void) => subscribeToNativeChatComposerDraft(scope, listener),
    [scope]
  )
  return useSyncExternalStore(subscribe, () => botItemCommentDraftState(scope))
}

export function botItemRecoveredReplyLine(
  bot: BotRef,
  item: Pick<BotItem, 'uid' | 'waitingAsk' | 'question' | 'status'>,
  events: readonly BotItemEvent[],
  line: BotItemWaitingLine | null,
  draftState: string,
  pending: readonly BotItemPendingComment[]
): BotItemWaitingLine | 'sending' | null | undefined {
  if (draftState === 'empty' || draftState === 'busy') {
    return undefined
  }
  const [askId, index] = draftState.split(':')
  const waitingAsk = events.length > 0 ? (botItemHostWaitingAsk(item) ?? line?.eventId) : undefined
  const changed =
    (parseBotItemEventId(waitingAsk ?? '') ?? 0) > (parseBotItemEventId(askId ?? '') ?? Infinity)
  const hasAnswer = (entry: BotItemPendingComment): boolean =>
    !entry.failed &&
    (!changed || parseBotItemEventId(entry.eventId ?? '') === null) &&
    (entry.intent?.askId ?? entry.origin) === askId
  if (
    askId &&
    index !== undefined &&
    (readBotItemPendingComments(botItemPendingCommentKey(bot, item.uid)).some(hasAnswer) ||
      pending.some(hasAnswer))
  ) {
    return 'sending'
  }
  return line !== null &&
    line.id === draftState &&
    events.some(({ id }) => id === line.eventId) &&
    botHostTakes(bot, BOTS_ITEM_COMMENT_QUESTION_ID_RUNTIME_CAPABILITY)
    ? line
    : null
}

export function botItemOpenDraftLines(
  line: BotItemWaitingLine | null,
  pending: readonly BotItemPendingComment[]
): BotItemWaitingLine[] {
  return line && !pending.some((entry) => !entry.failed && entry.intent?.askId === line.eventId)
    ? [line]
    : []
}

export function botItemVisibleRecoveredReply(line: ReturnType<typeof botItemRecoveredReplyLine>) {
  return line === undefined ? undefined : { line: line === 'sending' ? null : line }
}

/** What each box's draft replies to, in the same draft store beside it, so a restart keeps both. */
export const botItemReplyTargetDrafts: BotItemReplyTargetStore = {
  read: readNativeChatDraftCache,
  write: (key, value) => writeNativeChatDraftCache(key, value),
  subscribe: subscribeToNativeChatComposerDraft
}

/** Puts a dropped comment's words back in the box, unless the owner has typed or attached since. */
export function returnBotItemCommentDraft(bot: BotRef, uid: string, text: string): void {
  const scope = botItemCommentDraftScope(bot, uid)
  const draft = readNativeChatComposerDraft(scope)
  if (text.trim() && !draft.text.trim() && draft.images.length === 0) {
    putBackBotItemReplyTarget(botItemReplyTargetDrafts, scope)
    writeNativeChatDraftCache(scope, text)
  }
}
