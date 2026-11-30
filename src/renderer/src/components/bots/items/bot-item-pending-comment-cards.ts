import type { BotItemActivityEntry } from '../../../../../shared/bots/bot-item-activity'
import type { BotItemPendingComment } from '../../../../../shared/bots/bot-item-pending-comments'
import {
  botItemPendingAnswersOnly,
  botItemPendingWordsBesideAnswers
} from '../../../../../shared/bots/bot-item-sent-answers'

export function botItemPendingCommentCards(
  entries: readonly BotItemActivityEntry[],
  pending: readonly BotItemPendingComment[] | undefined,
  sent: ReadonlyMap<string, readonly (string | null)[]> | undefined
) {
  return (
    pending?.flatMap((sending) => {
      const { intent } = sending
      // Answers on their way show on their question's lines already; words or files beyond them
      // show here.
      const shown = intent && sent?.get(intent.askId)
      const ask = intent
        ? entries.find((entry) => entry.kind === 'comment' && entry.event.id === intent.askId)
        : undefined
      const onLines =
        intent &&
        shown &&
        ask?.kind === 'comment' &&
        !ask.onAsk &&
        ask.answers &&
        intent.answers.every(
          (words, index) =>
            !words ||
            (shown[index] === words &&
              (!ask.answers?.[index] ||
                (intent.shape.decisions.length > 1 && ask.byOrder?.[index])))
        )
      if (onLines && botItemPendingAnswersOnly(sending)) {
        return []
      }
      const beside = onLines ? botItemPendingWordsBesideAnswers(sending) : null
      return [{ event: sending.event, failed: sending.failed, beside }]
    }) ?? []
  )
}
