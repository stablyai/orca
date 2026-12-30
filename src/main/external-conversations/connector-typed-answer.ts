// A message typed while a chat app shows a question that takes words: it answers that question.
import type { ConnectorPromptCards, PromptCardRetirement } from './connector-prompt-cards'
import { answersNothing } from './external-conversation-direct-command'
import type { ExternalConversationHost } from './external-conversation-host'
import type { ExternalConversationSeam } from './external-conversation-seam'
import type { ConnectorMessage, ConversationKey } from './external-conversation-types'

/** True when `message` needs nothing more; otherwise it goes to the chat as any message does. */
export async function answerByTyping<C extends { promptId: string }>(input: {
  cards: ConnectorPromptCards<C>
  seam: ExternalConversationSeam
  host: ExternalConversationHost
  key: ConversationKey
  deliveryId: string
  message: Pick<ConnectorMessage, 'text' | 'asker' | 'reply'>
  /** Whether its sender may answer, and wrote it after seeing `card`. */
  mayAnswer: (card: C) => boolean
  retire: (cards: readonly C[], why: PromptCardRetirement) => Promise<void>
  say: (notice: string) => Promise<unknown>
}): Promise<boolean> {
  const { cards, seam, host, key, deliveryId, message } = input
  // A message that came again was handled: it is never the next question's, and starts no turn.
  if (seam.receipts.known(key, deliveryId)) {
    return true
  }
  const card = cards.awaitingWords(key.externalId)
  if (
    !card ||
    !message.text.trim() ||
    !input.mayAnswer(card) ||
    (await answersNothing(host.chat, key, seam.linkedChat(key)?.sessionId, message))
  ) {
    return false
  }
  const { text, asker, reply } = message
  const result = await seam.receipts.run(key, deliveryId, 'connector.send', [text], () =>
    seam.answer(host, key, card.promptId, { text }, { deliveryId, asker, reply })
  )
  const accepted = result.outcome === 'accepted'
  // Not pending: somebody was faster, and the words still reach the chat.
  if (accepted || (result.outcome === 'refused' && result.reason === 'prompt_not_pending')) {
    if (cards.drop(card)) {
      await input.retire([card], { kind: accepted ? 'answered_here' : 'closed' })
    }
    return accepted
  }
  await input.say("Couldn't confirm your answer. Check the question in Orca.")
  return true
}
