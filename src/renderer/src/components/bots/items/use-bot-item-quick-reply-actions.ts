// An item view's quick replies, as its question lines and a list beside it take them: each goes through
// the view's comment box or its send path. None for a deleted item.
import { useMemo } from 'react'
import type { BotRef } from '@/lib/bot-hosts'
import type { BotItemHeldAnswer } from '../../../../../shared/bots/items/bot-item-held-answers'
import type { BotItemCommentBoxHandle } from './comments/BotItemCommentBox'
import { botItemOtherDraftsScope } from './questions/bot-item-other-drafts'
import type {
  BotItemQuickReplyActions,
  useBotItemQuestionSteps
} from './questions/use-bot-item-question-steps'

export function useBotItemQuickReplyActions(
  comment: React.RefObject<BotItemCommentBoxHandle | null>,
  deleted: boolean,
  offline: boolean,
  { quick, answerNone, answerWaiting, steps, sent }: ReturnType<typeof useBotItemQuestionSteps>,
  viewBot: BotRef,
  uid: string
): BotItemQuickReplyActions | undefined {
  return useMemo(
    () =>
      deleted
        ? undefined
        : {
            send: quick,
            sendDisabled: offline,
            edit: (text: string) => {
              answerWaiting()
              comment.current?.fill(text)
            },
            restore: (answer: BotItemHeldAnswer, plain?: boolean) => {
              // A comment of its own answers no line, whatever the box names next.
              const bind = plain ? answerNone : answerWaiting
              bind()
              return comment.current?.restore(answer, plain) ?? false
            },
            type: (words?: string) => {
              answerWaiting()
              comment.current?.answer(words)
            },
            steps,
            sent,
            // The bot the steps and sends key by, not the card's owning bot, for a reassigned item.
            otherDraftsScope: (askId: string) => botItemOtherDraftsScope(viewBot, uid, askId)
          },
    [deleted, offline, comment, quick, answerNone, answerWaiting, steps, sent, viewBot, uid]
  )
}
