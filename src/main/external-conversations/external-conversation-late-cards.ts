import type { ConnectorEvent } from '#shared/connectors/connector-cloud-contract'
import type { ExternalConversationLink } from '#shared/connectors/external-conversation-link'
import { connectorReplyWords } from '#shared/agent-session/journal/journal-connector-reply-turn'
import type { ChatTurnEnd } from './external-conversation-turn-ends'
import { conversationId } from './external-conversation-types'

// By conversation, its newest turn that ended before the cloud took its question. The answer waits in
// the queue with the question in it; `rest`, the words without it, goes once the cloud has the card.
type LateCard = { promptId: string; answers: unknown[]; rest?: string; shown?: true }
const late = new Map<string, LateCard>()

export function expectCard(
  { news, ended }: Pick<ChatTurnEnd, 'news' | 'ended'>,
  link: ExternalConversationLink,
  promptId: string
): ChatTurnEnd['news'] {
  const card: LateCard = { promptId, answers: [] }
  late.set(conversationId(link), card)
  const readTurn = async () => {
    const turn = await news.readTurn()
    const rest = turn.withoutAsyncQuestions?.(new Set([promptId]))
    if (rest) {
      const words = (link.bot ? rest.turnBotProse : rest.turnProse) ?? ''
      card.rest = connectorReplyWords(words, { bot: Boolean(link.bot) }) || undefined
      card.answers = [ended.turnId, ...(turn.stamps ?? []).map((stamp) => stamp.deliveryId)]
    }
    return turn
  }
  return { ...news, readTurn }
}

export const cardShown = (promptId: string): void =>
  late.forEach((card) => card.promptId === promptId && (card.shown = true))

export function lateCardOf(event: ConnectorEvent): LateCard | undefined {
  if (event.kind !== 'reply' && event.kind !== 'turn-ended') {
    return undefined
  }
  const card = late.get(conversationId(event.conversation))
  const answer = event.kind === 'reply' ? event.answerDeliveryId : event.turnId
  return card?.answers.includes(answer) ? card : undefined
}

/** Read as each request goes: the cloud has answered everything sent before it. */
export function withoutShownCard(event: ConnectorEvent): ConnectorEvent {
  const card = lateCardOf(event)
  if (card?.shown && event.kind === 'turn-ended' && event.lastAssistantMessage) {
    return { ...event, lastAssistantMessage: card.rest }
  }
  return card?.shown && event.kind === 'reply' && event.prose
    ? { ...event, prose: card.rest, outcome: card.rest ? 'answered' : 'quiet' }
    : event
}
