import { createContext, useContext } from 'react'
import type { BotItemQuestionStepsSend } from '../../../../../../shared/bots/items/use-bot-item-question-steps'
import { botItemAnswerWords } from '../../../../../../shared/bots/items/bot-item-answer-lines'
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
