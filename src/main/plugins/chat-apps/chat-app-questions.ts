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
import type { ChatAppStateStore } from './chat-app-state-store'
import type { ChatAppWorkingPosts } from './chat-app-working-posts'

/** A question that the assistant asked in the chat, as a post. */
type Card = {
  externalId: string
  promptId: string
  post?: string
  sentAt?: number
  choices?: readonly { id: string; label: string }[]
  /** The assistant works on meanwhile, so other words are for it. */
  isAside: boolean
}

/** Says only what `answered` takes in that place. */
function howToAnswer(isDirect: boolean, datesAll: boolean, what: string): string {
  if (!datesAll) {
    // Not every app has replies either.
    return `Reply to this message with ${what}, or answer in Orca.`
  }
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
      working: Pick<ChatAppWorkingPosts, 'handle'>
    }
  ) {}

  /** Also what makes Orca note how the turns of these chats end. `replay`: an account just connected,
   *  and what was asked meanwhile has to be shown there. */
  watch(replay = false): void {
    const seam = this.unwatch && !replay ? null : this.deps.seam()
    if (seam) {
      this.unwatch = rewatchLocal(seam, this.deps.host(), this.unwatch, (event) => {
        if (event.kind !== 'snapshot' && event.conversation.source === 'plugin') {
          this.deps.working.handle(event)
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
  async answered(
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
    const hasFiles = Boolean(message.files?.length)
    const isOpen = replyTo && this.cards.awaitingWords(key.externalId)?.post === replyTo.id
    if (
      replyTo &&
      this.deps.state.wasQuestion(account, message.chat.id, replyTo.id) &&
      (!isOpen || hasFiles)
    ) {
      await this.say(
        key.externalId,
        isOpen
          ? 'A file cannot answer that question. Reply to it with words only, or answer in Orca.'
          : 'That question can no longer be answered here. Write what you want as a new message.'
      )
      return true
    }
    if (hasFiles) {
      return false
    }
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
          : (isDirect || addressed === 'me') && Number(sentAt) > Number(card.sentAt)) &&
        !(card.isAside && choice(card) === null),
      sendsItself: ({ isAside }) => isAside,
      choice,
      retire: async () => undefined,
      say: (text) => this.say(key.externalId, text)
    })
  }

  private ops({ conversation }: ConversationEvent): PromptCardOps<Card> {
    const { externalId } = conversation
    return {
      post: async (prompt) => {
        const { kind, account, chat } = parsePluginConversation(externalId)
        const isDirect = kind === 'direct'
        const { state } = this.deps
        await state.ready()
        const { masked, text } = connectorPromptText(prompt, isDirect)
        const choices = takesTypedChoice(prompt) ? prompt.options : undefined
        const list = fitOptionMeanings((room) =>
          optionMeanings(choices ?? [], room, true).join('\n')
        )
        const takesWords = choices || (prompt.kind === 'unsupported' && prompt.byReply)
        const how = takesWords
          ? howToAnswer(
              isDirect,
              state.datesAll(account),
              choices ? 'the number or the words of your choice' : 'your answer'
            )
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
        if (takesWords && post) {
          state.asked(account, chat, post)
          // Not awaited: somebody may answer at once.
          void state.saved().catch(() => undefined)
        }
        return { externalId, promptId: prompt.promptId, post, sentAt, choices, isAside }
      },
      onShown: (promptId) => this.deps.seam()?.promptShown?.(conversation, promptId),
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
