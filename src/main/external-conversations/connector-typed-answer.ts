// A message typed while a chat app shows a question that takes words: it answers that question.
import type { ConnectorPromptCards, PromptCardRetirement } from './connector-prompt-cards'
import type { ExternalConversationHost } from './external-conversation-host'
import type { ExternalConversationSeam } from './external-conversation-seam'
import type { ConnectorMessage, ConversationKey } from './external-conversation-types'

/** Signs that people type around a choice. */
const MOST_SIGNS = 20

function spoken(text: string): string {
  const said = text.trim()
  let start = 0
  let end = said.length
  while (start < end && `"'“‘(`.includes(said[start]!)) {
    start += 1
  }
  while (end > start && `"'”’).!`.includes(said[end - 1]!)) {
    end -= 1
  }
  return said.slice(start, end).toLocaleLowerCase()
}

/** The one choice that the words name, by its number in the list or by its label; else null. */
export function typedChoice(
  options: readonly { id: string; label: string }[],
  text: string
): string | null {
  const longest = Math.max(...options.map(({ label }) => label.trim().length))
  const said = text.trim().length <= longest + MOST_SIGNS && spoken(text)
  if (!said) {
    return null
  }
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
  /** The question, when it was shown before a restart and `cards` does not have it. */
  shownBefore?: C
  /** Its answer travels as a message of its own, which has the receipt of this delivery. */
  sendsItself?: (card: C) => boolean
  /** Which of its choices the words name, null for none; left out when any words are the answer. */
  choice?: (card: C) => string | null | undefined
  /** How it is answered, for words that name none of its choices. */
  how?: string
  retire: (cards: readonly C[], why: PromptCardRetirement) => Promise<void>
  say: (notice: string) => Promise<unknown>
}): Promise<boolean> {
  const { cards, seam, host, key, deliveryId, message } = input
  // A message that came again was handled: it is never the next question's, and starts no turn.
  if (seam.receipts.known(key, deliveryId)) {
    return true
  }
  const card = cards.awaitingWords(key.externalId) ?? input.shownBefore
  if (!card || !message.text.trim() || !input.mayAnswer(card)) {
    return false
  }
  const optionId = input.choice?.(card)
  if (optionId === null) {
    if (card === input.shownBefore) {
      // It may be long closed, and must not stand in the way of what people write.
      return false
    }
    await input.say(['That is none of the choices.', input.how].filter(Boolean).join(' '))
    return true
  }
  const { text, asker, reply } = message
  const answer = () =>
    seam.answer(host, key, card.promptId, optionId ? { optionId } : { text }, {
      deliveryId,
      asker,
      reply
    })
  const result = input.sendsItself?.(card)
    ? await answer()
    : await seam.receipts.run(key, deliveryId, 'connector.send', [text], answer)
  const accepted = result.outcome === 'accepted'
  // Not pending: somebody was faster, and the words still reach the chat.
  if (accepted || (result.outcome === 'refused' && result.reason === 'prompt_not_pending')) {
    if (cards.drop(card) || card === input.shownBefore) {
      await input.retire([card], { kind: accepted ? 'answered_here' : 'closed' })
    }
    if (!accepted && optionId) {
      // A lone number would be an order that nobody gave.
      await input.say('That question is closed. Write in full what you want.')
      return true
    }
    return accepted
  }
  await input.say("Couldn't confirm your answer. Check the question in Orca.")
  return true
}
