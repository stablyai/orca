import type { ExternalConversationSeam } from './external-conversation-seam'
import type { ExternalConversationHost } from './external-conversation-host'
import type { ConnectorPromptCards, PromptCardRetirement } from './connector-prompt-cards'
import type { ConnectorSource } from '#shared/connectors/external-conversation-link'

export async function answerCardReply<C extends { externalId: string; promptId: string }>(input: {
  source: ConnectorSource
  seam: ExternalConversationSeam
  host: () => ExternalConversationHost
  cards: ConnectorPromptCards<C>
  card: C | undefined
  text: string
  canAnswer: () => boolean
  isStale?: () => boolean
  retire: (cards: C[], why: PromptCardRetirement) => Promise<void>
  notify: (message: string) => Promise<unknown>
}): Promise<boolean> {
  const { source, seam, host, cards, card, text, canAnswer, retire, notify } = input
  if (!canAnswer()) {
    await notify('Only the owner or invited people can answer this question.')
    return true
  }
  if (!card) {
    await notify('This question is no longer open here. Check it in Orca.')
    return true
  }
  if (!text.trim()) {
    await notify('Reply with an answer or choose Skip.')
    return true
  }
  const result = await seam.answer(
    host(),
    { source, externalId: card.externalId },
    card.promptId,
    { text },
    { isStale: () => input.isStale?.() || !canAnswer() }
  )
  if (result.outcome === 'refused' && input.isStale?.()) {
    return false
  }
  if (result.outcome === 'refused' && !canAnswer()) {
    return true
  }
  if (
    result.outcome === 'accepted' ||
    (result.outcome === 'refused' && result.reason === 'prompt_not_pending')
  ) {
    const why: PromptCardRetirement = {
      kind: result.outcome === 'accepted' ? 'answered_here' : 'closed'
    }
    if (cards.drop(card, why)) {
      await retire([card], why)
    }
  } else {
    await notify(
      result.outcome === 'refused' && result.reason === 'option_not_offered'
        ? 'Reply with the listed numbers, separated by commas.'
        : 'Could not confirm your answer. Check the question in Orca.'
    )
  }
  return true
}
