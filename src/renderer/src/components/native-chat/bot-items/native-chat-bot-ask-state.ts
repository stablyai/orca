// What a Needs you card shows for its item as read: the ask it waits on and its first open line, or,
// once answered, closed or replaced, the newest ask's question and its first answer.
import {
  botItemQuestionLine,
  type BotItemDecision,
  type BotItemQuestionShape
} from '../../../../../shared/bots/bot-item-ask'
import {
  botItemQuestionPairing,
  botItemWaitingAsk
} from '../../../../../shared/bots/bot-item-question-answers'
import type { BotItem, BotItemEvent } from '../../../../../shared/bots/bot-items'

export type NativeChatBotAskState =
  | { kind: 'loading' }
  | {
      kind: 'open'
      askId: string
      shape: BotItemQuestionShape
      decision: BotItemDecision
    }
  | { kind: 'settled'; question: string | null; answer: string | null }

/** What the card shows for the item as read: the ask it waits on and its first open line, else the
 *  newest ask and its first answer. */
export function nativeChatBotAskState(
  item: Pick<BotItem, 'status' | 'question' | 'waitingAsk'> | null,
  events: readonly BotItemEvent[],
  eventsRead: boolean
): NativeChatBotAskState {
  if (!item || !eventsRead) {
    return { kind: 'loading' }
  }
  const waiting = botItemWaitingAsk(item, events)
  const open = waiting?.answers.indexOf(null) ?? -1
  const decision = waiting?.shape.decisions[open]
  if (waiting && decision) {
    return { kind: 'open', askId: waiting.askId, shape: waiting.shape, decision }
  }
  const newest = [...botItemQuestionPairing(item, events).questions.values()].at(-1)
  const first = newest?.shape.decisions[0]
  const answer = newest?.answers.find((event) => event !== null)
  const words = typeof answer?.data.text === 'string' ? answer.data.text : null
  return {
    kind: 'settled',
    question: first ? botItemQuestionLine(first.question) : (item.question?.text ?? null),
    answer: words
  }
}
