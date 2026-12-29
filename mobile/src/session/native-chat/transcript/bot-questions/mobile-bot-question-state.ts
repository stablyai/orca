// Where a question the bot asked stands now: still waiting, answered (and with what), or moved on.
// A note only knows the moment it was asked, so this comes from the item itself.
import {
  botItemHostWaitingAsk,
  botItemQuestionPairing,
  type BotItemQuestionPairing,
  type BotItemQuestionParseCache
} from '../../../../../../src/shared/bots/items/bot-item-question-answers'
import { botItemNamedAnswers } from '../../../../../../src/shared/bots/items/bot-item-answer-lines'
import type { BotItemDecision } from '../../../../../../src/shared/bots/items/bot-item-ask'
import {
  botItemCommentImages,
  parseBotItemEventId,
  type BotItem,
  type BotItemCommentImage,
  type BotItemEvent
} from '../../../../../../src/shared/bots/items/bot-items'

export type MobileBotQuestionAnswer = {
  key: string
  /** Names the send it came from, where the sender gave one. */
  requestId: string | null
  text: string
  images: BotItemCommentImage[]
}

export type MobileBotQuestionState =
  /** `decisions`: what it asks, once read; several, or one to pick many from, need the item's page. */
  | {
      kind: 'open'
      decisions: readonly BotItemDecision[] | null
      /** The bot's own words around it, which the card leaves to the item's page. */
      body: string
    }
  | { kind: 'answered'; answers: readonly MobileBotQuestionAnswer[] }
  /** No longer waiting, without an answer this phone knows of; `gone` when the host no longer has the item. */
  | { kind: 'closed'; gone?: true }

const OPEN_UNREAD: MobileBotQuestionState = { kind: 'open', decisions: null, body: '' }

export type MobileBotQuestionRead = {
  item: BotItem
  events: BotItemEvent[]
  /** More history to read; null once it is all here, or as far back as this looks. */
  earlier: string | null
}

export type MobileBotQuestionCache = WeakMap<
  readonly BotItemEvent[],
  {
    status: BotItem['status']
    questions: BotItemQuestionPairing['questions']
  }
>

function pairedQuestions(
  read: MobileBotQuestionRead,
  cache?: MobileBotQuestionCache,
  parsed?: BotItemQuestionParseCache
) {
  const { item, events } = read
  const cached = cache?.get(events)
  if (cached?.status === item.status) {
    return cached.questions
  }
  const { questions } = botItemQuestionPairing(item, events, parsed)
  cache?.set(events, { status: item.status, questions })
  return questions
}

export function mobileBotQuestionState(
  /** Absent on an older note, which names no question: its item says whether one still waits. */
  questionId: string | undefined,
  read: MobileBotQuestionRead | 'gone' | null,
  cache?: MobileBotQuestionCache,
  parsed?: BotItemQuestionParseCache
): MobileBotQuestionState {
  if (!read) {
    return OPEN_UNREAD
  }
  if (read === 'gone') {
    return { kind: 'closed', gone: true }
  }
  const { item } = read
  if (questionId === undefined) {
    return item.status === 'needs_you' ? OPEN_UNREAD : { kind: 'closed' }
  }
  const asked = parseBotItemEventId(questionId)
  const newest = item.lastEventId ? parseBotItemEventId(item.lastEventId) : null
  // The note can land before the read that has its question.
  if (asked !== null && newest !== null && newest < asked) {
    return OPEN_UNREAD
  }
  const entry = pairedQuestions(read, cache, parsed).get(questionId)
  if (entry?.waiting || botItemHostWaitingAsk(item) === questionId) {
    const own = item.question?.eventId === questionId ? item.question.decisions : undefined
    return {
      kind: 'open',
      decisions: entry?.shape.decisions ?? own ?? null,
      body: entry?.shape.body ?? ''
    }
  }
  if (!entry && read.earlier !== null) {
    // Its answer can be further back than what is read.
    return OPEN_UNREAD
  }
  const answers = [...new Set(entry?.answers.filter((event) => event !== null))]
  if (!entry || answers.length === 0) {
    return { kind: 'closed' }
  }
  return {
    kind: 'answered',
    answers: answers.map((event) => {
      const text = typeof event.data.text === 'string' ? event.data.text : ''
      // One question's answer can come as "Question → answer"; the question is already on screen.
      const [named] =
        entry.shape.decisions.length === 1 ? botItemNamedAnswers(entry.shape, text) : []
      return {
        key: event.id,
        requestId: typeof event.data.requestId === 'string' ? event.data.requestId : null,
        text: named ?? text,
        images: botItemCommentImages(event.data)
      }
    })
  }
}
