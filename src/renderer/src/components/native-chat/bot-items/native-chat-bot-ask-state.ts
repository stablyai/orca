// What a Needs you card shows for its item as read: the ask it waits on and its first open line, or,
// once answered, closed or replaced, the newest ask's question and its first answer.
import {
  botItemQuestionLine,
  type BotItemDecision,
  type BotItemQuestionShape
} from '../../../../../shared/bots/bot-item-ask'
import {
  botItemQuestionPairing,
  botItemHostWaitingAsk
} from '../../../../../shared/bots/bot-item-question-answers'
import {
  parseBotItemEventId,
  type BotItem,
  type BotItemEvent
} from '../../../../../shared/bots/bot-items'
import type { NativeChatBotAskedItem } from '../../../../../shared/native-chat/transcript/bot-chat/native-chat-bot-chat-rows'

export type NativeChatBotAskState =
  | { kind: 'loading' }
  | { kind: 'unavailable' }
  | {
      kind: 'open'
      askId: string
      shape: BotItemQuestionShape
      decision: BotItemDecision
      answerLine: number
    }
  | { kind: 'settled'; question: string | null; answer: string | null }

/** What the card shows for the item as read: the ask it waits on and its first open line, else the
 *  newest ask and its first answer. */
export function nativeChatBotAskState(
  item: Pick<BotItem, 'status' | 'question' | 'waitingAsk'> | null,
  events: readonly BotItemEvent[],
  eventsRead: boolean,
  note?: Pick<NativeChatBotAskedItem, 'questionEventId' | 'question' | 'legacyWriteEnd'>,
  hasEarlier = false
): NativeChatBotAskState {
  if (!item || !eventsRead) {
    return { kind: 'loading' }
  }
  const { questions } = botItemQuestionPairing(item, events)
  const matching =
    note?.question && !hasEarlier
      ? events.filter(
          (event) =>
            questions.has(event.id) &&
            event.data.text === note.question &&
            (note.legacyWriteEnd === undefined ||
              (parseBotItemEventId(event.id) ?? Infinity) <= note.legacyWriteEnd)
        )
      : []
  const askId = note
    ? (note.questionEventId ?? (matching.length === 1 ? matching[0]?.id : undefined))
    : [...questions.keys()].at(-1)
  const entry = askId ? questions.get(askId) : undefined
  const answerLine = entry?.answers.indexOf(null) ?? -1
  const decision = entry?.shape.decisions[answerLine]
  if (askId && entry && decision && entry.waiting && botItemHostWaitingAsk(item) === askId) {
    return { kind: 'open', askId, shape: entry.shape, decision, answerLine }
  }
  if (askId && botItemHostWaitingAsk(item) === askId && !entry) {
    return { kind: 'unavailable' }
  }
  const first = entry?.shape.decisions[0]
  const answer = entry?.answers[0]
  return {
    kind: 'settled',
    question: first
      ? botItemQuestionLine(first.question)
      : (note?.question ?? item.question?.text ?? null),
    answer: typeof answer?.data.text === 'string' ? answer.data.text : null
  }
}
