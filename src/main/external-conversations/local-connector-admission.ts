import { refusalOf } from './external-conversation-chain'
import type { ExternalConversationHost } from './external-conversation-host'
import type { ExternalConversationSeam } from './external-conversation-seam'
import {
  refused,
  type ConnectorStartInput,
  type ConversationKey,
  type Delivery
} from './external-conversation-types'

export async function deliverLocalMessage(
  seam: Pick<ExternalConversationSeam, 'start' | 'send' | 'linkedChat'>,
  host: ExternalConversationHost,
  key: ConversationKey,
  id: string,
  input: ConnectorStartInput,
  newThread = false,
  rebuildOnReset?: () => Promise<ConnectorStartInput>,
  options?: { signal?: AbortSignal }
): Promise<Delivery> {
  if (options?.signal?.aborted) {
    return refused(refusalOf(options.signal))
  }
  const existing = !newThread ? seam.linkedChat?.(key, input.target.botId) : null
  // A DM link still bound to the bot's Chat moves to its own chat via seam.start (botChatFor).
  if (existing && !(input.target.kind === 'bot' && existing.bot?.kind === 'bot-chat')) {
    try {
      const sent = await seam.send(
        host,
        key,
        id,
        {
          text: input.prompt,
          asker: input.asker,
          reply: input.reply,
          ...(input.images?.length ? { images: input.images } : {})
        },
        {
          ...(options?.signal ? { signal: options.signal } : {}),
          expectedSessionId: existing.sessionId,
          ...(input.target.botId ? { expectedBotId: input.target.botId } : {})
        }
      )
      if (sent.outcome !== 'refused' || sent.reason !== 'chat_gone') {
        return sent
      }
    } catch (error) {
      if (!(error instanceof Error && error.message === 'external_conversation_not_found')) {
        throw error
      }
    }
    if (options?.signal?.aborted) {
      return refused(refusalOf(options.signal))
    }
    const fresh = rebuildOnReset ? await rebuildOnReset() : input
    if (options?.signal?.aborted) {
      return refused(refusalOf(options.signal))
    }
    const owner = fresh.target.botId ? seam.linkedChat?.(key)?.bot?.botId : undefined
    if (owner && owner !== fresh.target.botId) {
      return refused('conversation_cancelled')
    }
    const startOptions = {
      ...(options?.signal ? { signal: options.signal } : {}),
      ...(fresh.target.botId ? { expectedBotId: fresh.target.botId } : {})
    }
    return (
      await seam.start(
        host,
        key,
        id,
        fresh,
        Object.keys(startOptions).length > 0 ? startOptions : undefined
      )
    ).initial
  }
  // Pin the initial start to the owner observed at lookup (including null when unowned) so
  // another bot claiming the key while queued is refused without blocking intentional moves.
  const observedOwner = seam.linkedChat ? (seam.linkedChat(key)?.bot?.botId ?? null) : undefined
  const initialOptions = {
    ...(options?.signal ? { signal: options.signal } : {}),
    ...(observedOwner !== undefined ? { expectedBotId: observedOwner } : {})
  }
  return (
    await seam.start(
      host,
      key,
      id,
      input,
      Object.keys(initialOptions).length > 0 ? initialOptions : undefined
    )
  ).initial
}
