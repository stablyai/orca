import { createContext, useContext } from 'react'
import type { BotItemQuestionStepsSend } from '../../../../../shared/bots/use-bot-item-question-steps'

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
