// The desktop's pending comments on an item: sent through the bot's host, a failure as a toast.
import { useEffect, useSyncExternalStore } from 'react'
import { toast } from 'sonner'
import { botRefKey, type BotRef } from '@/lib/bot-hosts'
import type { Bot } from '../../../../../shared/bot-types'
import { botSharePersonName } from '../../../../../shared/bots/bot-home-of'
import {
  BOTS_ITEM_COMMENT_PLAIN_RUNTIME_CAPABILITY,
  BOTS_ITEM_COMMENT_QUESTION_ID_RUNTIME_CAPABILITY,
  BOTS_ITEM_COMMENT_REQUEST_ID_RUNTIME_CAPABILITY,
  BOTS_ITEM_COMMENT_SKILLS_RUNTIME_CAPABILITY,
  BOTS_ITEM_COMMENT_SKIPPED_RUNTIME_CAPABILITY
} from '../../../../../shared/bot-runtime-capabilities'
import type { BotItemEvent } from '../../../../../shared/bots/bot-items'
import {
  BotItemCommentMayHaveArrived,
  botItemPendingCommentText,
  createBotItemPendingCommentsHook,
  type BotItemPendingComments
} from '../../../../../shared/bots/bot-item-pending-comments'
import { botItemRefusedReplyText } from '../../../../../shared/bots/bot-item-refused-reply'
import { useTranslate } from '@/i18n/use-translate'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import { botErrorMessage } from '../bot-presentation'
import { botHostTakes } from '../bot-host-capability'
import { commentOnBotItem } from './use-bot-items'
import { returnBotItemCommentDraft } from './bot-item-comment-draft'
import { readNativeChatDraftCache } from '../../native-chat/drafts/native-chat-draft-views'
import { botItemClearDeliveredAnswers, botItemHeldAnswersScope } from './bot-item-held-answers'
import { rereadBotItemView } from './use-bot-item-view'

const usePendingComments = createBotItemPendingCommentsHook({ useEffect, useSyncExternalStore })

export function useBotItemPendingComments(
  bot: BotRef & Partial<Pick<Bot, 'shareViewer'>>,
  uid: string,
  events: readonly BotItemEvent[]
): BotItemPendingComments {
  const t = useTranslate()
  const { shareViewer } = bot
  const person = shareViewer
    ? {
        accountId: shareViewer.accountId,
        name: botSharePersonName({ shareViewer }, shareViewer.accountId)
      }
    : undefined
  return usePendingComments(`${botRefKey(bot)}\0${uid}`, events, {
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
          !entry.requestId &&
          error instanceof RuntimeRpcCallError &&
          error.response.deliveryUnknown
        ) {
          throw new BotItemCommentMayHaveArrived(
            t(
              'bots.items.write.unknown',
              'The connection dropped while sending, so it may have arrived. Check Activity after it reconnects before sending again.'
            )
          )
        }
        throw error
      }),
    failed: (error, replaced) =>
      toast.error(
        replaced
          ? t('bots.items.ask.replaced', 'The agent asked a new question. Read it, then reply.')
          : error instanceof BotItemCommentMayHaveArrived
            ? error.message
            : botErrorMessage(error)
      ),
    // An ask of several keeps its picks held for its card's recovery row; only the words they don't
    // keep go back to the box.
    returnText: (text, { intent }) => {
      const held = intent
        ? readNativeChatDraftCache(botItemHeldAnswersScope(bot, uid, intent.askId))
        : ''
      returnBotItemCommentDraft(bot, uid, botItemRefusedReplyText(intent, text, held))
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
    skipped: botHostTakes(bot, BOTS_ITEM_COMMENT_SKIPPED_RUNTIME_CAPABILITY),
    ...(person ? { person } : {})
  })
}
