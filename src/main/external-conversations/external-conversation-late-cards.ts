import type { ConnectorEvent } from '#shared/connectors/connector-cloud-contract'
import type { ExternalConversationLink } from '#shared/connectors/external-conversation-link'
import { connectorReplyWords } from '#shared/agent-session/journal/journal-connector-reply-turn'
import type { ChatTurnEnd } from './external-conversation-turn-ends'
import { conversationId } from './external-conversation-types'

// By prompt id, turns that ended before the cloud took their question. The answer waits in the queue
// with the question in it; `rest`, the words without it, goes once the cloud has the card.
type LateCard = { conversation: string; answers: unknown[]; rest?: string; shown?: true }
const late = new Map<string, LateCard>()
const MAX_LATE = 200

/** `openId`: the turn's question, while the cloud hasn't said that it has the card. */
export function expectCard(
  { news, ended }: Pick<ChatTurnEnd, 'news' | 'ended'>,
  link: ExternalConversationLink,
  openId: string | null
): ChatTurnEnd['news'] {
  const conversation = conversationId(link)
  // Asked in an earlier turn: that turn's answer holds it.
  const promptId = openId && !late.has(openId) ? openId : null
  const card: LateCard = { conversation, answers: [] }
  if (promptId) {
    late.set(promptId, card)
    if (late.size > MAX_LATE) {
      late.delete(late.keys().next().value!)
    }
  }
  const readTurn = async () => {
    const turn = await news.readTurn()
    const deliveries: unknown[] = (turn.stamps ?? []).map((stamp) => stamp.deliveryId)
    // The chat went on for the same message: nothing kept of the turn before may touch this answer.
    for (const [id, old] of late) {
      const isSame = old !== card && old.conversation === conversation
      if (isSame && old.answers.some((answer) => deliveries.includes(answer))) {
        late.delete(id)
      }
    }
    const rest = promptId && turn.withoutAsyncQuestions?.(new Set([promptId]))
    if (rest) {
      const words = (link.bot ? rest.turnBotProse : rest.turnProse) ?? ''
      card.rest = connectorReplyWords(words, { bot: Boolean(link.bot) }) || undefined
      card.answers = [ended.turnId, ...deliveries]
    }
    return turn
  }
  return { ...news, readTurn }
}

export const cardShown = (promptId: string): void =>
  void Object.assign(late.get(promptId) ?? {}, { shown: true })

export function lateCardOf(event: ConnectorEvent): LateCard | undefined {
  if (event.kind !== 'reply' && event.kind !== 'turn-ended') {
    return undefined
  }
  const conversation = conversationId(event.conversation)
  const answer = event.kind === 'reply' ? event.answerDeliveryId : event.turnId
  return [...late.values()].find(
    (card) => card.conversation === conversation && card.answers.includes(answer)
  )
}

/** Read once, as its request is first put together: the cloud has answered everything before it. */
export function withoutShownCard(event: ConnectorEvent): ConnectorEvent {
  const card = lateCardOf(event)
  if (card?.shown && event.kind === 'turn-ended' && event.lastAssistantMessage) {
    return { ...event, lastAssistantMessage: card.rest }
  }
  return card?.shown && event.kind === 'reply' && event.prose
    ? { ...event, prose: card.rest, outcome: card.rest ? 'answered' : 'quiet' }
    : event
}
