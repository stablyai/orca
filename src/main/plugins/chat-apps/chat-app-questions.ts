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
import { rewatchLocal } from '../../external-conversations/external-conversation-watch-audiences'
import type { ChatAppOutbox } from './chat-app-outbox'

/** A question that the assistant asked in the chat, as a post. */
type Card = { externalId: string; promptId: string; post?: string; sentAt?: number }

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
    }
  ) {}

  /** Also what makes Orca note how the turns of these chats end. `replay`: an account just connected,
   *  and what was asked meanwhile has to be shown there. */
  watch(replay = false): void {
    const seam = this.unwatch && !replay ? null : this.deps.seam()
    if (seam) {
      this.unwatch = rewatchLocal(seam, this.deps.host(), this.unwatch, (event) => {
        if (event.kind !== 'snapshot' && event.conversation.source === 'plugin') {
          void this.cards
            .handle(event, this.ops(event))
            .catch((error: unknown) => console.warn('[chat-apps] could not show a question', error))
        }
      })
    }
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
            sentAt !== undefined &&
            card.sentAt !== undefined &&
            sentAt > card.sentAt),
      retire: async () => undefined,
      say: (text) => this.say(key.externalId, text)
    })
  }

  private ops({ conversation }: ConversationEvent): PromptCardOps<Card> {
    const { externalId } = conversation
    return {
      post: async (prompt) => {
        const isDirect = parsePluginConversation(externalId).kind === 'direct'
        const { masked, text } = connectorPromptText(prompt, isDirect)
        // Not every app says when a message was written, and then only a reply counts.
        const { how } = connectorPromptText(prompt, false)
        const asksIn = this.deps.seam()?.linkedChat(conversation)?.sessionId
        const result = await this.say(externalId, masked ? text : `${text}\n\n${how}`, asksIn)
        if (result.kind === 'unknown') {
          // It may be there, so it is not asked again; the owner can answer in Orca.
          return null
        }
        if (result.kind !== 'done') {
          throw new Error(`the chat app did not take it: ${result.kind}`)
        }
        const { id: post, sentAt } = result
        return masked ? null : { externalId, promptId: prompt.promptId, post, sentAt }
      },
      retire: async (cards, why) => {
        if (why.kind === 'answered') {
          await Promise.all(cards.map((card) => this.say(card.externalId, '✓ Answered in Orca')))
        }
      }
    }
  }

  private say(externalId: string, text: string, asksIn?: string) {
    const { account } = parsePluginConversation(externalId)
    return this.deps.outbox.say(account, externalId, text, { joins: true, asksIn })
  }
}
