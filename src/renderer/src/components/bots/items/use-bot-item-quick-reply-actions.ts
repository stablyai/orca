// An item view's quick replies, as its question lines and a list beside it take them: each goes through
// the view's comment box or its send path. None for a deleted item.
import { useMemo } from 'react'
import type { BotItemHeldAnswer } from '../../../../../shared/bots/bot-item-held-answers'
import type { BotItemCommentBoxHandle } from './BotItemCommentBox'
import type {
  BotItemQuickReplyActions,
  useBotItemQuestionSteps
} from './use-bot-item-question-steps'

export function useBotItemQuickReplyActions(
  comment: React.RefObject<BotItemCommentBoxHandle | null>,
  deleted: boolean,
  { quick, answerNone, answerWaiting, steps, sent }: ReturnType<typeof useBotItemQuestionSteps>
): BotItemQuickReplyActions | undefined {
  return useMemo(
    () =>
      deleted
        ? undefined
        : {
            send: quick,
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
            sent
          },
    [deleted, comment, quick, answerNone, answerWaiting, steps, sent]
  )
}
