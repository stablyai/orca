// The desktop's pending comments on an item: sent through the bot's host, a failure as a toast.
import { useEffect, useSyncExternalStore } from 'react'
import { toast } from 'sonner'
import type { BotRef } from '@/lib/bot-hosts'
import {
  BOTS_ITEM_COMMENT_PLAIN_RUNTIME_CAPABILITY,
  BOTS_ITEM_COMMENT_QUESTION_ID_RUNTIME_CAPABILITY,
  BOTS_ITEM_COMMENT_REQUEST_ID_RUNTIME_CAPABILITY,
  BOTS_ITEM_COMMENT_SKILLS_RUNTIME_CAPABILITY,
  BOTS_ITEM_COMMENT_SKIPPED_RUNTIME_CAPABILITY
} from '../../../../../shared/bot-runtime-capabilities'
import { botItemHeldAnswer } from '../../../../../shared/bots/bot-item-held-answers'
import { botItemWaitingLine } from '../../../../../shared/bots/bot-item-question-answers'
import {
  botItemPendingCommentText,
  createBotItemPendingCommentsHook,
  type BotItemEditableRefusal,
  type BotItemPendingComments
} from '../../../../../shared/bots/bot-item-pending-comments'
import { botItemRefusedReplyText } from '../../../../../shared/bots/bot-item-refused-reply'
import { useTranslate } from '@/i18n/use-translate'
import { botErrorMessage } from '../bot-presentation'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import { botHostTakes } from '../bot-host-capability'
import { commentOnBotItem } from './use-bot-items'
import {
  botItemCommentDraftIsEmpty,
  botItemCommentDraftScope,
  botItemPendingCommentKey,
  returnBotItemCommentDraft
} from './bot-item-comment-draft'
import { readNativeChatDraftCache } from '../../native-chat/drafts/native-chat-draft-views'
import {
  botItemClearDeliveredAnswers,
  botItemCommentTextLimit,
  botItemEditOccupiedNotice,
  botItemHeldAnswersLimitNotice,
  botItemHeldAnswersScope,
  botItemRejectedReplyDraft,
  returnBotItemHeldAnswer
} from './bot-item-held-answers'
import { rereadBotItemView, type BotItemViewRead } from './use-bot-item-view'

const usePendingComments = createBotItemPendingCommentsHook({ useEffect, useSyncExternalStore })

class BotItemCommentEditableRefusal extends Error {
  constructor(
    message: string,
    readonly reason: BotItemEditableRefusal
  ) {
    super(message)
  }
}

export function useBotItemPendingComments(
  bot: BotRef,
  uid: string,
  view: Pick<BotItemViewRead, 'item' | 'eventsRead' | 'events'>,
  onRecovered?: (askId?: string) => void
): BotItemPendingComments {
  const t = useTranslate()
  const { events, eventsRead, item } = view
  const heldAt = (askId: string | undefined): string =>
    askId ? readNativeChatDraftCache(botItemHeldAnswersScope(bot, uid, askId)) : ''
  return usePendingComments(botItemPendingCommentKey(bot, uid), events, {
    post: (entry) =>
      commentOnBotItem(
        bot,
        uid,
        botItemPendingCommentText(entry),
        entry.paths,
        entry.requestId ?? undefined,
        entry.questionId ?? undefined,
        entry.plain,
        entry.skills,
        entry.skipped
      ).catch((error: unknown) => {
        if (
          error instanceof RuntimeRpcCallError &&
          error.code === 'item_changed' &&
          entry.intent?.recovered
        ) {
          rereadBotItemView(bot, uid)
          throw new BotItemCommentEditableRefusal(
            t(
              'bots.items.ask.recoverReplacedReply',
              'The question changed. Edit this reply to send it as a separate comment.'
            ),
            'replaced'
          )
        }
        const limit = botItemCommentTextLimit(botItemPendingCommentText(entry))
        if (
          limit &&
          error instanceof RuntimeRpcCallError &&
          error.code === 'invalid_argument' &&
          error.message.startsWith(`text is ${limit.length} characters; the limit is ${limit.max}.`)
        ) {
          throw new BotItemCommentEditableRefusal(botItemHeldAnswersLimitNotice(t, limit), 'length')
        }
        throw error
      }),
    failed: (error, replaced) =>
      toast.error(
        replaced
          ? t('bots.items.ask.replaced', 'The agent asked a new question. Read it, then reply.')
          : error instanceof BotItemCommentEditableRefusal
            ? error.message
            : botErrorMessage(error)
      ),
    editableRefusal: (error) =>
      error instanceof BotItemCommentEditableRefusal ? error.reason : undefined,
    // An ask of several keeps its picks held for its card's recovery row; only the words they don't
    // keep go back to the box.
    returnText: (text, { intent }) => {
      returnBotItemCommentDraft(
        bot,
        uid,
        botItemRefusedReplyText(intent, text, heldAt(intent?.askId))
      )
    },
    recover: (entry) => {
      const askId = entry.intent?.askId
      const draft = botItemRejectedReplyDraft(entry, heldAt(askId))
      if (draft === null) {
        onRecovered?.(askId)
        return true
      }
      const scope = botItemCommentDraftScope(bot, uid)
      if (!botItemCommentDraftIsEmpty(scope)) {
        toast.error(botItemEditOccupiedNotice(t))
        return false
      }
      const line =
        entry.editableRefusal === 'length' &&
        (entry.intent?.shape.decisions.length ?? 0) < 2 &&
        entry.questionId &&
        item &&
        eventsRead &&
        events.some(({ id }) => id === entry.questionId)
          ? botItemWaitingLine(item, events)
          : null
      const activeLine = line?.eventId === entry.questionId ? line : null
      const target = activeLine?.id ?? 'separate'
      const restored = returnBotItemHeldAnswer(
        scope,
        draft ?? botItemHeldAnswer(botItemPendingCommentText(entry), entry.paths, entry.skills),
        target
      )
      if (!restored) {
        toast.error(
          t(
            'bots.items.ask.recoveryNotSaved',
            'Could not save the draft. Your unsent reply is still in Activity.'
          )
        )
        return false
      }
      onRecovered?.()
      if (!draft) {
        toast.info(
          t(
            'bots.items.ask.recoveredFullReply',
            'The full reply with its original skills is ready to edit as a separate comment.'
          )
        )
      } else if (target === 'separate') {
        toast.info(
          t('bots.items.ask.recoveredSeparateReply', 'This draft will send as a separate comment.')
        )
      }
      return true
    },
    // The host has a question the item's view hasn't read: the view open now (maybe not the one this
    // was sent from, after Back and the item again) reads it, so its box stops naming the old one.
    refresh: () => rereadBotItemView(bot, uid),
    // Its answers leave the ask's held picks: the host has them.
    delivered: ({ intent }) => {
      if (intent && intent.shape.decisions.length > 1) {
        botItemClearDeliveredAnswers(botItemHeldAnswersScope(bot, uid, intent.askId), intent)
      }
    },
    requestIds: botHostTakes(bot, BOTS_ITEM_COMMENT_REQUEST_ID_RUNTIME_CAPABILITY),
    questionIds: botHostTakes(bot, BOTS_ITEM_COMMENT_QUESTION_ID_RUNTIME_CAPABILITY),
    plain: botHostTakes(bot, BOTS_ITEM_COMMENT_PLAIN_RUNTIME_CAPABILITY),
    skills: botHostTakes(bot, BOTS_ITEM_COMMENT_SKILLS_RUNTIME_CAPABILITY),
    skipped: botHostTakes(bot, BOTS_ITEM_COMMENT_SKIPPED_RUNTIME_CAPABILITY)
  })
}
