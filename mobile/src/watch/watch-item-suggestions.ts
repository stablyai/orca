import {
  botItemQuestionLine,
  botItemQuickReplyText,
  type BotItemQuestionShape
} from '../../../src/shared/bots/items/bot-item-ask'
import { botItemWaitingAsk } from '../../../src/shared/bots/items/bot-item-question-answers'
import type { BotItem, BotItemEvent } from '../../../src/shared/bots/items/bot-items'
import { translate } from '../i18n/mobile-i18n'
import type { WatchSuggestedAsk, WatchSuggestedItemReply } from './watch-contract'

type ItemAsk = Pick<BotItem, 'status' | 'question' | 'waitingAsk'>
export const WATCH_ITEM_FREEFORM_SUGGESTION = 'no-ask'

function choices(item: ItemAsk, events: readonly BotItemEvent[]) {
  if (item.status !== 'needs_you') {
    return null
  }
  const waiting = botItemWaitingAsk(item, events)
  const question = item.question
  if (!waiting && !question && !item.waitingAsk) {
    const options = ['Continue', 'Looks good'].map((text) => ({ id: text, label: text, text }))
    return { id: WATCH_ITEM_FREEFORM_SUGGESTION, groups: [{ question: '', options }] }
  }
  if (
    !waiting &&
    (!question ||
      (item.waitingAsk && item.waitingAsk !== question.eventId) ||
      (question.decisions?.length && events.some((event) => event.id === question.eventId)))
  ) {
    return null
  }
  const id = waiting?.askId ?? question?.eventId
  if (!id) {
    return null
  }
  const shape: BotItemQuestionShape = waiting?.shape ?? {
    body: '',
    decisions: question?.decisions ?? []
  }
  const groups = shape.decisions
    .flatMap((decision, index) =>
      waiting?.answers[index]
        ? []
        : [
            {
              question: botItemQuestionLine(decision.question),
              options: decision.replies
                .flatMap((reply, optionIndex) =>
                  !reply.label.trim() || reply.label.length > 120
                    ? []
                    : [
                        {
                          id: `${index}:${optionIndex}`,
                          label: reply.label,
                          ...(reply.recommended ? { recommended: true as const } : {}),
                          text: botItemQuickReplyText(shape, decision, reply)
                        }
                      ]
                )
                .slice(0, 8)
            }
          ]
    )
    .filter((group) => group.options.length > 0)
    .slice(0, 4)
  if (shape.decisions.length === 0 && question?.eventId === id) {
    const yes = translate('session.smartKeys.yes', 'Yes')
    const no = translate('session.smartKeys.no', 'No')
    groups.push({
      question: botItemQuestionLine(question.gist ?? question.text),
      options: [
        { id: 'yes', label: yes, text: yes },
        { id: 'no', label: no, text: no }
      ]
    })
  }
  return { id, groups }
}

export function watchItemSuggestedAsk(item: ItemAsk): WatchSuggestedAsk | null {
  const ask = choices(item, [])
  return (
    ask && {
      id: ask.id,
      groups: ask.groups.map((group) => ({
        question: Array.from(group.question).slice(0, 80).join(''),
        options: group.options.map(({ text: _text, ...option }) => option)
      }))
    }
  )
}

export function resolveWatchItemSuggestion(
  item: ItemAsk,
  events: readonly BotItemEvent[],
  reply: WatchSuggestedItemReply
): string | null {
  const ask = choices(item, events)
  return ask?.id === reply.askId
    ? (ask.groups.flatMap((group) => group.options).find((option) => option.id === reply.optionId)
        ?.text ?? null)
    : null
}
