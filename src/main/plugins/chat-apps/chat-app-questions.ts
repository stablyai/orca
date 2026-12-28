import { parsePluginConversation } from '#shared/connectors/plugin-chat-accounts'
import type { ChatIncoming } from '#shared/plugins/workers/plugin-chat-protocol'
import {
  ConnectorPromptCards,
  connectorPromptText,
  type PromptCardOps
} from '../../external-conversations/connector-prompt-cards'
import { answerByTyping } from '../../external-conversations/connector-typed-answer'
import type { ConversationEvent } from '../../external-conversations/external-conversation-events'
import type { ExternalConversationHost } from '../../external-conversations/external-conversation-host'
import type { ExternalConversationSeam } from '../../external-conversations/external-conversation-seam'
import type { ConnectorStartInput } from '../../external-conversations/external-conversation-types'
import { asLocalBridge } from '../../external-conversations/external-conversation-watch-audiences'
import type { ChatAppOutbox } from './chat-app-outbox'

/** A question that the assistant asked in the chat, as a post. */
type Card = { externalId: string; promptId: string; post?: string; at: number }

/** Shows the questions of an assistant in the chat app, and reads what people type as the answer. */
export class ChatAppQuestions {
  private readonly cards = new ConnectorPromptCards<Card>(
    ({ externalId, promptId }) => `${externalId}\n${promptId}`
  )
  private unwatch: (() => void) | null = null

  constructor(
    private readonly deps: {
      seam: () => ExternalConversationSeam | null
      host: () => ExternalConversationHost
      outbox: ChatAppOutbox
      now?: () => number
    }
  ) {}

  /** Also what makes Orca note how the turns of these chats end. */
  watch(): void {
    this.unwatch ??=
      this.deps.seam()?.watch(asLocalBridge(this.deps.host()), (event) => {
        if (event.kind !== 'snapshot' && event.conversation.source === 'plugin') {
          void this.cards
            .handle(event, this.ops(event))
            .catch((error: unknown) => console.warn('[chat-apps] could not show a question', error))
        }
      }) ?? null
  }

  close(): void {
    this.unwatch?.()
    this.unwatch = null
    this.cards.clear()
  }

  forget(account: string): void {
    this.cards.clear(`${account}:`)
  }

  /** True when the message was the answer to a question, and needs nothing more. */
  answered(
    seam: ExternalConversationSeam,
    key: { source: 'plugin'; externalId: string },
    deliveryId: string,
    { asker, reply }: ConnectorStartInput,
    message: ChatIncoming,
    mayAnswer: boolean
  ): Promise<boolean> {
    const { replyTo, sender, sentAt } = message
    return answerByTyping({
      cards: this.cards,
      seam,
      host: this.deps.host(),
      key,
      deliveryId,
      message: { text: message.text.trim(), asker, reply },
      mayAnswer: (card) =>
        mayAnswer &&
        !sender.bot &&
        (replyTo
          ? replyTo.id === card.post
          : parsePluginConversation(key.externalId).kind === 'direct' &&
            (sentAt === undefined || sentAt >= card.at)),
      retire: async () => undefined,
      say: (text) => this.say(key.externalId, text)
    })
  }

  private ops({ conversation: { externalId } }: ConversationEvent): PromptCardOps<Card> {
    return {
      post: async (prompt) => {
        const isDirect = parsePluginConversation(externalId).kind === 'direct'
        const { masked, text, how } = connectorPromptText(prompt, isDirect)
        // Whole seconds are all that some apps say about a message.
        const at = Math.floor((this.deps.now ?? Date.now)() / 1_000) * 1_000
        const result = await this.say(externalId, masked ? text : `${text}\n\n${how}`)
        if (result.kind !== 'done') {
          throw new Error(`the chat app did not take it: ${result.kind}`)
        }
        return masked
          ? null
          : { externalId, promptId: prompt.promptId, ...(result.id ? { post: result.id } : {}), at }
      },
      retire: async (cards, why) => {
        if (why.kind === 'answered') {
          await Promise.all(cards.map((card) => this.say(card.externalId, '✓ Answered in Orca')))
        }
      }
    }
  }

  private say(externalId: string, text: string) {
    const { account } = parsePluginConversation(externalId)
    return this.deps.outbox.say(account, externalId, text, { joins: true })
  }
}
