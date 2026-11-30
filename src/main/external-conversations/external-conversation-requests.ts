import { isBotAgent } from '../../shared/bot-types'
import { CHAT_GONE_REFUSAL } from '../../shared/connectors/connector-cloud-contract'
import {
  runConnectorRequest,
  type ImageDestination,
  type PreparedImages
} from './connector-image-preparation'
import { botChatFor, linkedBotChat } from './external-conversation-bots'
import type { LinkableChat } from './external-conversation-chat-delivery'
import type { ConversationChain } from './external-conversation-chain'
import type {
  ExternalConversationHost,
  ExternalConversationSeamDeps
} from './external-conversation-host'
import { findLink, type LinkedConversation } from './external-conversation-links'
import {
  refused,
  type ConnectorMessage,
  type ConnectorStartInput,
  type ConversationKey,
  type ConversationStart,
  type Delivery
} from './external-conversation-types'

type Request = ConnectorMessage & { deliveryId: string }

export function connectorRequests(
  deps: Pick<ExternalConversationSeamDeps, 'store' | 'receipts' | 'askerImages'> & {
    chain: ConversationChain
    linked: (key: ConversationKey, worktreeId: string) => void
    settleGone: (key: ConversationKey, delivery: Delivery) => Delivery
    deliverToChat: (
      host: ExternalConversationHost,
      key: ConversationKey,
      chat: LinkableChat,
      message: Request,
      signal: AbortSignal,
      prepared?: PreparedImages
    ) => Promise<Delivery>
    deliver: (
      host: ExternalConversationHost,
      key: ConversationKey,
      link: LinkedConversation,
      message: Request,
      signal: AbortSignal,
      prepared?: PreparedImages
    ) => Promise<Delivery>
  }
) {
  const { store, chain, receipts, askerImages } = deps
  function imageDestination(
    host: ExternalConversationHost,
    key: ConversationKey,
    bot: LinkableChat['bot']
  ): ImageDestination | undefined {
    if (!bot || !host.bots || host.bots.refusal(bot.botId)) {
      return undefined
    }
    const linked = linkedBotChat(store, key, bot)
    const agent = linked?.agent ?? host.bots.agent?.(bot.botId)
    return agent ? { agent, bot, sessionId: linked?.sessionId } : undefined
  }

  return {
    /** A bot's conversation starts a native chat even while status hooks are off. */
    async start(
      host: ExternalConversationHost,
      key: ConversationKey,
      deliveryId: string,
      input: ConnectorStartInput
    ): Promise<ConversationStart> {
      const { agent, target, prompt, ...message } = input
      const request = { ...message, text: prompt, deliveryId }
      const initial = await runConnectorRequest({
        host,
        chain,
        receipts,
        askerImages,
        key,
        deliveryId,
        method: 'connector.start',
        payload: [agent, target, prompt],
        message: request,
        destination: () => (isBotAgent(agent) ? imageDestination(host, key, target) : undefined),
        deliver: async (signal, prepared) => {
          if (!isBotAgent(agent)) {
            return refused('unsupported_agent')
          }
          const chat = await botChatFor(store, host.bots, key, target)
          return 'outcome' in chat
            ? chat
            : deps.deliverToChat(host, key, chat, request, signal, prepared)
        }
      })
      return { conversation: key, initial }
    },
    send(
      host: ExternalConversationHost,
      key: ConversationKey,
      deliveryId: string,
      message: ConnectorMessage
    ): Promise<Delivery> {
      let preparingLink: LinkedConversation | null = null
      return runConnectorRequest({
        host,
        chain,
        receipts,
        askerImages,
        key,
        deliveryId,
        method: 'connector.send',
        payload: [message.text],
        message,
        queued: () => {
          const queued = findLink(store, key)
          if (queued) {
            deps.linked(key, queued.workspace.worktreeId)
          }
        },
        destination: () => {
          preparingLink = findLink(store, key)
          return imageDestination(host, key, preparingLink?.link.bot)
        },
        deliver: async (signal, prepared) => {
          const linked = findLink(store, key)
          if (!linked) {
            if (preparingLink) {
              return deps.settleGone(key, refused(CHAT_GONE_REFUSAL))
            }
            throw new Error('external_conversation_not_found')
          }
          const delivered = await deps.deliver(
            host,
            key,
            linked,
            { ...message, deliveryId },
            signal,
            prepared
          )
          return deps.settleGone(key, delivered)
        }
      })
    }
  }
}
