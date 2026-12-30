import { createContext, useContext } from 'react'
import type { BotItemQuestionStepsSend } from '../../../../../../shared/bots/items/use-bot-item-question-steps'
import { botItemAnswerWords } from '../../../../../../shared/bots/items/bot-item-answer-lines'
import type { BotItemQuestionShape } from '../../../../../../shared/bots/items/bot-item-ask'
import {
  botItemLoneCommentOverLimit,
  type BotItemHeldAnswersLimit
} from '../../../../../../shared/bots/items/bot-item-held-answers'
import type { botItemWaitingAsk } from '../../../../../../shared/bots/items/bot-item-question-answers'

/** Where the item floats (the Activity popover): called once an answer to its question is sent, so it closes. */
export const BotItemAnswerSentContext = createContext<(() => void) | null>(null)

/** `send`, then where the item floats, closes it after an answer; a comment of its own (`plain`)
 *  answers no question and keeps it open. A failed send still shows as a toast and on the item. */
export function useBotItemAnswerSend(send: BotItemQuestionStepsSend): BotItemQuestionStepsSend {
  const answerSent = useContext(BotItemAnswerSentContext)
  return (text, paths, questionId, plain, ...rest) => {
    send(text, paths, questionId, plain, ...rest)
    if (plain !== true) {
      answerSent?.()
    }
  }
}

/** What words sent to the waiting ask answer, kept with the send so a refusal gives them back. */
export function botItemAskedIntent(asked: ReturnType<typeof botItemWaitingAsk>, words: string) {
  return asked
    ? {
        askId: asked.askId,
        shape: asked.shape,
        answers: asked.shape.decisions.map((_, index) =>
          botItemAnswerWords(asked.shape, index, { text: words })
        )
      }
    : undefined
}

/** A prose-only answer: checked against the comment limit, then sent naming the ask and its intent so
 *  the host can tie it to the question, refuse a replaced one, and the card can track pending/failure. */
export function botItemProseAnswerSend(
  send: BotItemQuestionStepsSend,
  question: { eventId: string },
  shape: BotItemQuestionShape,
  words: string
): BotItemHeldAnswersLimit | null {
  const over = botItemLoneCommentOverLimit(words)
  if (over) {
    return over
  }
  send(words, [], question.eventId, false, undefined, undefined, {
    askId: question.eventId,
    shape,
    answers: []
  })
  return null
}
