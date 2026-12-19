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
  rebuildOnReset?: () => Promise<ConnectorStartInput>
): Promise<Delivery> {
  const existing = !newThread ? seam.linkedChat?.(key, input.target.botId) : null
  // A DM link still bound to the bot's Chat moves to its own chat via seam.start (botChatFor).
  if (existing && !(input.target.kind === 'bot' && existing.bot?.kind === 'bot-chat')) {
    try {
      const sent = await seam.send(host, key, id, {
        text: input.prompt,
        asker: input.asker,
        reply: input.reply,
        ...(input.images?.length ? { images: input.images } : {})
      })
      if (sent.outcome !== 'refused' || sent.reason !== 'chat_gone') {
        return sent
      }
    } catch (error) {
      if (!(error instanceof Error && error.message === 'external_conversation_not_found')) {
        throw error
      }
    }
    const fresh = rebuildOnReset ? await rebuildOnReset() : input
    return (await seam.start(host, key, id, fresh)).initial
  }
  return (await seam.start(host, key, id, input)).initial
}
