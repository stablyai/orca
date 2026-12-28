import { parsePluginConversation } from '#shared/connectors/plugin-chat-accounts'
import type { ChatIncoming } from '#shared/plugins/workers/plugin-chat-protocol'
import {
  ConnectorPromptCards,
  connectorPromptText,
  takesTypedChoice,
  type PromptCardOps
} from '../../external-conversations/connector-prompt-cards'
import { answerByTyping, typedChoice } from '../../external-conversations/connector-typed-answer'
import { isAsyncQuestionPrompt } from '../../external-conversations/external-conversation-chat-prompts'
import type { ConversationEvent } from '../../external-conversations/external-conversation-events'
import type { ExternalConversationHost } from '../../external-conversations/external-conversation-host'
import {
  fitOptionMeanings,
  optionMeanings
} from '../../external-conversations/external-conversation-option-meanings'
import type { ExternalConversationSeam } from '../../external-conversations/external-conversation-seam'
import type { ConnectorStartInput } from '../../external-conversations/external-conversation-types'
import { rewatchLocal } from '../../external-conversations/external-conversation-watch-audiences'
import type { ChatAppOutbox } from './chat-app-outbox'
import type { ChatAppShownQuestion, ChatAppStateStore } from './chat-app-state-store'

/** A question that the assistant asked in the chat, as a post. */
type Card = ChatAppShownQuestion & { externalId: string }

/** Says only what `answered` takes in that place. */
function howToAnswer(isDirect: boolean, hasChoices: boolean): string {
  const what = hasChoices ? 'the number or the words of your choice' : 'your answer'
  return isDirect ? `Type ${what} here.` : `Reply to this message and mention me with ${what}.`
}

/** Shows the questions of an assistant in the chat app, and reads what people type as the answer. */
export class ChatAppQuestions {
  private readonly cards = new ConnectorPromptCards<Card>(
    ({ externalId, promptId }) => `${externalId}\n${promptId}`,
    true
  )
  private unwatch: (() => void) | null = null

  constructor(
    private readonly deps: {
      seam: () => ExternalConversationSeam | null
      host: () => ExternalConversationHost
      outbox: ChatAppOutbox
      state: ChatAppStateStore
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
    const { replyTo, sender, sentAt, addressed } = message
    const { kind, account } = parsePluginConversation(key.externalId)
    const isDirect = kind === 'direct'
    const text = message.text.trim()
    const shown = this.deps.state.question(account, key.externalId)
    const choice = ({ choices }: Card) => choices && typedChoice(choices, text)
    return answerByTyping({
      cards: this.cards,
      seam,
      host: this.deps.host(),
      key,
      deliveryId,
      message: { text, asker, reply },
      mayAnswer: (card) =>
        mayAnswer &&
        !sender.bot &&
        (replyTo
          ? replyTo.id === card.post
          : (isDirect || addressed === 'me') && !(Number(sentAt) <= Number(card.sentAt))) &&
        !(card.isAside && choice(card) === null),
      shownBefore: shown && { ...shown, externalId: key.externalId },
      sendsItself: ({ isAside }) => isAside,
      choice,
      how: howToAnswer(isDirect, true),
      retire: async (cards) => this.settle(cards),
      say: (text) => this.say(key.externalId, text)
    })
  }

  private ops({ conversation }: ConversationEvent): PromptCardOps<Card> {
    const { externalId } = conversation
    return {
      post: async (prompt) => {
        const { kind, account } = parsePluginConversation(externalId)
        const isDirect = kind === 'direct'
        await this.deps.state.ready()
        const shown = this.deps.state.question(account, externalId)
        if (shown?.promptId === prompt.promptId) {
          return { ...shown, externalId }
        }
        const { masked, text } = connectorPromptText(prompt, isDirect)
        const choices = takesTypedChoice(prompt) ? prompt.options : undefined
        const list = fitOptionMeanings((room) =>
          optionMeanings(choices ?? [], room, true).join('\n')
        )
        const takesWords = choices || (prompt.kind === 'unsupported' && prompt.byReply)
        const how = takesWords
          ? howToAnswer(isDirect, choices !== undefined)
          : connectorPromptText(prompt, isDirect).how
        const asksIn = this.deps.seam()?.linkedChat(conversation)?.sessionId
        const result = await this.say(
          externalId,
          masked ? text : [text, list, how].filter(Boolean).join('\n\n'),
          asksIn
        )
        if (result.kind === 'unknown') {
          // It may be there, so it is not asked again; the owner can answer in Orca.
          return null
        }
        if (result.kind !== 'done') {
          throw new Error(`the chat app did not take it: ${result.kind}`)
        }
        const { id: post, sentAt } = result
        if (masked) {
          return null
        }
        const isAside = isAsyncQuestionPrompt(prompt)
        const card = { promptId: prompt.promptId, post, sentAt, choices, isAside }
        if (takesWords) {
          this.deps.state.asked(account, externalId, card)
        }
        return { ...card, externalId }
      },
      onShown: (promptId) => this.deps.seam()?.promptShown?.(conversation, promptId),
      retire: async (cards, why) => {
        this.settle(cards)
        if (why.kind === 'answered') {
          await Promise.all(cards.map((card) => this.say(card.externalId, '✓ Answered in Orca')))
        }
      }
    }
  }

  private settle(cards: readonly Card[]): void {
    for (const { externalId, promptId } of cards) {
      const { account } = parsePluginConversation(externalId)
      this.deps.state.settled(account, externalId, promptId)
    }
  }

  private say(externalId: string, text: string, asksIn?: string) {
    const { account } = parsePluginConversation(externalId)
    return this.deps.outbox.say(account, externalId, text, { joins: true, asksIn })
  }
}
