// A message typed while a chat app shows a question that takes words: it answers that question.
import type { ConnectorPromptCards, PromptCardRetirement } from './connector-prompt-cards'
import type { ExternalConversationHost } from './external-conversation-host'
import type { ExternalConversationSeam } from './external-conversation-seam'
import type { ConnectorMessage, ConversationKey } from './external-conversation-types'

const spoken = (text: string): string =>
  text
    .trim()
    .replace(/^["'“‘(]+|["'”’).!]+$/gu, '')
    .toLocaleLowerCase()

/** The one choice that the words name, by its number in the list or by its label; else null. */
export function typedChoice(
  options: readonly { id: string; label: string }[],
  text: string
): string | null {
  const said = spoken(text)
  const named = options.filter(
    ({ label }, index) => spoken(label) === said || String(index + 1) === said
  )
  return named.length === 1 ? named[0]!.id : null
}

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
  /** Which of its choices the words name, null for none; left out when any words are the answer. */
  choice?: (card: C) => string | null | undefined
  retire: (cards: readonly C[], why: PromptCardRetirement) => Promise<void>
  say: (notice: string) => Promise<unknown>
}): Promise<boolean> {
  const { cards, seam, host, key, deliveryId, message } = input
  // A message that came again was handled: it is never the next question's, and starts no turn.
  if (seam.receipts.known(key, deliveryId)) {
    return true
  }
  const card = cards.awaitingWords(key.externalId)
  if (!card || !message.text.trim() || !input.mayAnswer(card)) {
    return false
  }
  const optionId = input.choice?.(card)
  if (optionId === null) {
    await input.say('That is none of the choices. Answer with its number or its words.')
    return true
  }
  const { text, asker, reply } = message
  const result = await seam.receipts.run(key, deliveryId, 'connector.send', [text], () =>
    seam.answer(host, key, card.promptId, optionId ? { optionId } : { text }, {
      deliveryId,
      asker,
      reply
    })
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
