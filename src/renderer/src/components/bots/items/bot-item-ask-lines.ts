// The waiting ask's lines as the steps name them (`<askId>:<index>`), and what a reply to a
// one-question ask answers, kept with its send.
import type { BotItemQuestionShape } from '../../../../../shared/bots/bot-item-ask'
import { botItemAnswerWords } from '../../../../../shared/bots/bot-item-answer-lines'

/** The line `id` names in the ask `askId`, or null. */
export function botItemAskLineIndex(
  askId: string,
  shape: BotItemQuestionShape,
  id: string | null | undefined
): number | null {
  const index = shape.decisions.findIndex((_, at) => id === `${askId}:${at}`)
  return index === -1 ? null : index
}

/** What `text` answers on each line of the waiting ask, kept on this device with its send. */
export function botItemAskIntent(
  asked: { askId: string; shape: BotItemQuestionShape } | null,
  text: string
) {
  return asked
    ? {
        askId: asked.askId,
        shape: asked.shape,
        answers: asked.shape.decisions.map((_, index) =>
          botItemAnswerWords(asked.shape, index, { text })
        )
      }
    : undefined
}
