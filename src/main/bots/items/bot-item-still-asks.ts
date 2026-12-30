import { botItemQuestionShape } from '#shared/bots/items/bot-item-ask'
import { quotedBotItemQuestion } from '#shared/bots/items/bot-item-question-view'
import type { BotItemRecord } from './bot-items-schema'
import type { BotItemsTables } from './bot-items-tables'

/** What keeps an item in Needs you, as one fact for its bot. */
export function botItemStillAsks(
  tables: Pick<BotItemsTables, 'events'>,
  item: BotItemRecord,
  openQuestions: readonly string[]
): string {
  const id = item.questionEvent
  const plain = (id === null ? [] : tables.events(item.uid, id - 1, 1))
    // The owner's own Needs you note asks them nothing.
    .filter(({ actor }) => actor.kind === 'bot')
    .map(({ data }) => botItemQuestionShape(data))
    .flatMap(({ body, decisions }) => (decisions.length > 0 ? [] : [body]))
  const quotes = [...openQuestions, ...plain].map(quotedBotItemQuestion).filter(Boolean)
  const listed = quotes.length > 0 ? `: ${quotes.join(', ')}` : ''
  const [answers, those] = quotes.length > 1 ? ['answers', 'all of these'] : ['an answer', 'that']
  return `Item ${item.number} still needs ${answers} from your owner${listed}. The item moves to In progress (--status in-progress --comment) once your owner has answered ${those}, or has said somebody else decides.`
}
