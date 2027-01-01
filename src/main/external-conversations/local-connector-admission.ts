import type { ReadyAsker } from './external-conversation-chain'
import type { ExternalConversationHost } from './external-conversation-host'
import type { ExternalConversationSeam } from './external-conversation-seam'
import type { ConnectorStartInput, ConversationKey, Delivery } from './external-conversation-types'

export async function deliverLocalMessage(
  seam: Pick<ExternalConversationSeam, 'start' | 'send' | 'linkedChat'>,
  host: ExternalConversationHost,
  key: ConversationKey,
  id: string,
  input: ConnectorStartInput,
  newThread = false,
  /** Runs again when the message starts anew because its chat is gone. */
  prepare?: ReadyAsker
): Promise<Delivery> {
  const existing = !newThread ? seam.linkedChat?.(key, input.target.botId) : null
  // A DM link still bound to the bot's Chat moves to its own chat via seam.start (botChatFor).
  if (existing && !(input.target.kind === 'bot' && existing.bot?.kind === 'bot-chat')) {
    try {
      const message = {
        text: input.prompt,
        asker: input.asker,
        reply: input.reply,
        ...(input.images?.length ? { images: input.images } : {}),
        ...(input.sentBefore ? { sentBefore: input.sentBefore } : {}),
        ...(input.notAnAnswer ? { notAnAnswer: true as const } : {})
      }
      const sent = await seam.send(host, key, id, message, prepare)
      if (sent.outcome !== 'refused' || sent.reason !== 'chat_gone') {
        return sent
      }
    } catch (error) {
      if (!(error instanceof Error && error.message === 'external_conversation_not_found')) {
        throw error
      }
    }
  }
  return (await seam.start(host, key, id, input, prepare)).initial
}
