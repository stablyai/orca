import { randomBytes } from 'node:crypto'
import type { ConnectorPrompt } from '#shared/connectors/connector-cloud-contract'
import { parsePluginConversation, pluginIdPart } from '#shared/connectors/plugin-chat-accounts'
import type {
  ChatButton,
  ChatIncoming,
  ChatPress,
  ChatPressed,
  ChatSendResult
} from '#shared/plugins/workers/plugin-chat-protocol'
import {
  approvalLook,
  ConnectorPromptCards,
  connectorPromptText,
  promptCardEnd,
  promptCardPressed,
  takesTypedChoice,
  type PromptCardOps,
  type PromptCardRetirement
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
import { localReplyAccount } from '../../external-conversations/local-connector-replies'
import { rewatchLocal } from '../../external-conversations/external-conversation-watch-audiences'
import type { SenderRole } from '../../local-connectors/sender-role'
import type { ChatAppInboxAccount } from './chat-app-inbox'
import type { ChatAppSayOptions } from './chat-app-answer-rows'
import { approvalInOnePost, isAllOnButtons } from './chat-app-approval-text'
import { isPressedAt, postAt, type PressedPlace } from './chat-app-file-posts'
import type { ChatAppOutbox } from './chat-app-outbox'
import { cutPosts, escapePostText, unitOf } from './chat-app-post-text'
import type { ChatAppStateStore } from './chat-app-state-store'
import type { ChatAppWorkingPosts } from './chat-app-working-posts'

type Option = { id: string; label: string }

/** A question or an approval of the assistant in the chat, as a post. */
type Card = {
  /** What its buttons begin with. */
  token: string
  externalId: string
  promptId: string
  /** Its post, as far as it is known: the app may not name it. */
  at: PressedPlace
  /** Of that post, when it has buttons. */
  text?: string
  sentAt?: number
  /** What typing answers. */
  choices?: readonly Option[]
  /** What the buttons answer. */
  options?: readonly Option[]
  /** As they were sent, in the order of the options. */
  buttons?: readonly ChatButton[]
  isApproval: boolean
  /** The app has no buttons: a reply with the number or the words counts as a press. */
  isTyped: boolean
  /** The assistant works on meanwhile, so other words are for it. */
  isAside: boolean
  /** Nobody knows whether it arrived. Only a press would prove it. */
  isUnsure: boolean
}

const LATER_MS = 15_000
const HOUR_MS = 60 * 60_000
const NOT_SHOWN = 'This needs your approval, and it cannot be shown here in full.'
const OWN_WORDS =
  'Only your own words can answer that question. Reply without files or forwarded messages, or answer in Orca.'
const CLOSED = 'This can no longer be answered here.'
export const UNSURE = "Couldn't confirm your answer. Check in Orca."

/** Says only what `answered` takes in that place. */
function howToAnswer(isDirect: boolean, datesAll: boolean, isChoice: boolean): string {
  const what = isChoice ? 'the number or the words of your choice' : 'your answer'
  if (!datesAll) {
    // Not every app has replies either.
    return `Reply to this message with ${what}, or answer in Orca.`
  }
  return isDirect ? `Type ${what} here.` : `Reply to this message and mention me with ${what}.`
}

const meaningsOf = (choices: readonly Option[] = []): string =>
  fitOptionMeanings((room) => optionMeanings(choices, room, true).join('\n'))

/** None when the app has no room for all. */
function buttonsOf(
  options: readonly Option[],
  most: number | undefined,
  token: string,
  isApproval: boolean
): ChatButton[] | undefined {
  const buttons = options.map((option, index) => {
    const style = isApproval ? approvalLook(option) : undefined
    return { id: `${token}-${index}`, label: option.label, ...(style ? { style } : {}) }
  })
  return buttons.length > 0 && buttons.length <= (most ?? 0) ? buttons : undefined
}

/** What somebody decides on, for an app without buttons. Always a reply: a lone "1" allows nothing.
 *  All in one post, so that nobody decides on a part of it. */
function inReply(
  whole: string | null,
  options: readonly Option[],
  token: string,
  limits: { text: Parameters<typeof cutPosts>[1] } | undefined,
  isDirect: boolean
) {
  const buttons = buttonsOf(options, options.length, token, true)
  if (!whole || !limits || !buttons) {
    return undefined
  }
  const list = options.map(({ label }, index) => `${index + 1}. ${escapePostText(label)}`)
  const how = `Reply to this message${isDirect ? '' : ' and mention me'} with the number or the words of your choice, or answer in Orca.`
  const said = [whole, list.join('\n'), how].join('\n\n')
  return cutPosts(said, limits.text).length === 1
    ? { said, card: { text: whole, buttons } }
    : undefined
}

/** Which post it became. */
function arrived(result: Awaited<ReturnType<ChatAppOutbox['say']>>, chat: string) {
  const { id: post, sentAt } = result.kind === 'done' ? result : {}
  const at = post ? postAt(post, { ...result, chat }) : { chat, thread: result.sentTo }
  return { post, at, sentAt }
}

/** Shows the questions of an assistant in the chat app, and reads what people type as the answer. */
export class ChatAppQuestions {
  private readonly cards = new ConnectorPromptCards<Card>(({ token }) => token, true)
  /** Questions on their way to the chat app: somebody may press before Orca hears that it arrived. */
  private readonly onTheWay = new Map<string, Promise<Card | null>>()
  /** Cards that are being answered. */
  private readonly answering = new Map<Card, Promise<void>>()
  private unwatch: (() => void) | null = null
  private asksLater: ReturnType<typeof setTimeout> | undefined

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
    clearTimeout(this.asksLater)
    this.asksLater = undefined
    this.unwatch?.()
    this.unwatch = null
    this.cards.clear()
  }

  forget(account: string): void {
    this.cards.clear(`${account}:`)
  }

  /** The app had no time for a question: what is still open by then is shown. */
  private askLater(account: string, said: ChatSendResult): void {
    // Without a connection it is shown once there is one again.
    if (said.kind !== 'later' || !this.deps.outbox.connectionOf(account)) {
      return
    }
    this.asksLater ??= setTimeout(
      () => {
        this.asksLater = undefined
        this.watch(true)
      },
      Math.min(Math.max(said.afterMs ?? LATER_MS, 1_000), HOUR_MS)
    )
  }

  /** What is open in a chat is asked again under its new id: the old posts are out of reach. */
  moved(account: string, home: string): void {
    const { state } = this.deps
    const now = state.chatNow(account, home)
    for (const card of this.cards.under(`${account}:`)) {
      const { chat } = parsePluginConversation(card.externalId)
      // One on its way right now may be there already.
      if (state.homeOf(account, chat) === home && card.at.chat !== now) {
        this.cards.drop(card)
      }
    }
    this.watch(true)
  }

  /** The press that a reply stands for in an app without buttons, or what to say to it; null when it
   *  answers nothing that is decided with buttons elsewhere. */
  typed(
    externalId: string,
    { id, chat, thread, replyTo, sender, text, files, forwarded }: ChatIncoming
  ): ChatPress | string | null {
    const message = replyTo?.id
    const card = this.cards
      .under(externalId)
      .find(({ isTyped, at }) => isTyped && at.message === message && at.chat === chat.id)
    if (!card || !message || !isPressedAt(card.at, { chat: chat.id, thread, message })) {
      return null
    }
    if (files?.length || forwarded.length > 0) {
      return OWN_WORDS
    }
    const choice = typedChoice(card.options ?? [], text)
    const button = card.buttons?.[card.options?.findIndex((it) => it.id === choice) ?? -1]
    return button
      ? { id, at: { ...card.at, message }, button: button.id, sender }
      : 'That is none of the choices. Reply with a number or the words.'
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
    // An answer has only words that its sender wrote.
    const hasMore = Boolean(message.files?.length || message.forwarded?.length)
    const choice = ({ choices }: Card) => choices && typedChoice(choices, text)
    // Without an id nobody knows what it answers.
    const isReplyTo = (card: Card | null | undefined) =>
      replyTo?.id !== undefined &&
      replyTo.id === card?.at.message &&
      message.chat.id === card.at.chat
    const answers = (card: Card) =>
      mayAnswer &&
      !sender.bot &&
      (replyTo
        ? isReplyTo(card)
        : (isDirect || addressed === 'me') && Number(sentAt) > Number(card.sentAt)) &&
      !(card.isAside && choice(card) === null)
    const asked = this.cards.awaitingWords(key.externalId)
    // Somebody may be answering the same question right now, such as by a press.
    while (asked && !hasMore && this.answering.has(asked) && answers(asked)) {
      await this.answering.get(asked)
    }
    const card = this.cards.awaitingWords(key.externalId)
    if (asked && asked !== card && !replyTo && answers(asked) && choice(asked)) {
      // A lone number would be an order that nobody gave.
      await this.say(key.externalId, 'That question is closed. Write in full what you want.')
      return true
    }
    const isOpen = isReplyTo(card)
    if (
      replyTo?.id !== undefined &&
      this.deps.state.wasQuestion(account, message.chat.id, replyTo.id) &&
      (!isOpen || hasMore)
    ) {
      await this.say(
        key.externalId,
        isOpen
          ? OWN_WORDS
          : 'That question can no longer be answered here. Write what you want as a new message.'
      )
      return true
    }
    if (hasMore) {
      return false
    }
    const answer = answerByTyping({
      cards: this.cards,
      seam,
      host: this.deps.host(),
      key,
      deliveryId,
      message: { text, asker, reply },
      mayAnswer: answers,
      sendsItself: ({ isAside }) => isAside,
      choice,
      retire: this.retire,
      say: (text) => this.say(key.externalId, text)
    })
    // Nobody else may answer the same question meanwhile.
    if (card && !this.answering.has(card)) {
      this.hold(card, answer)
    }
    return answer
  }

  private hold(card: Card, answer: Promise<unknown>): void {
    const over = () => void this.answering.delete(card)
    this.answering.set(card, answer.then(over, over))
  }

  /** Somebody who may answer pressed a button. */
  async pressed(
    seam: ExternalConversationSeam,
    { id: account, appName, binding }: ChatAppInboxAccount,
    { id, at, button, sender }: ChatPress,
    roleNow: () => SenderRole | null
  ): Promise<ChatPressed> {
    const [token = ''] = button.split('-')
    const card = this.cards.find(token) ?? (await this.onTheWay.get(token))
    if (!card || this.cards.isSettled(token)) {
      // Such as one of before a restart.
      // Orca keeps no texts, and a post without one could be emptied: it stays as it is.
      return { note: CLOSED }
    }
    const place = parsePluginConversation(card.externalId)
    const choice = card.options?.[card.buttons?.findIndex((it) => it.id === button) ?? -1]
    // Asked again, as the post may just have been on its way.
    const role = roleNow()
    if (!role || !choice || place.account !== account || !isPressedAt(card.at, at)) {
      return { note: CLOSED }
    }
    if (this.answering.has(card)) {
      return { note: 'Somebody is answering this already.' }
    }
    // Perhaps the first word of the app on which post it became.
    card.at = card.at.message ? card.at : at
    const over = Promise.withResolvers<void>()
    this.hold(card, over.promise)
    try {
      const key = { source: 'plugin' as const, externalId: card.externalId }
      const answer = { optionId: choice.id }
      const result = await seam.answer(this.deps.host(), key, card.promptId, answer, {
        // As of a message: an answer to it goes under the question.
        deliveryId: [at.chat, at.message, 'press', id].map(pluginIdPart).join('/'),
        asker: {
          userId: sender.id,
          ...(sender.name ? { name: sender.name } : {}),
          role,
          appName,
          place: {
            kind: place.kind === 'direct' ? 'direct_message' : 'group_message',
            id: at.chat
          },
          text: choice.label,
          context: []
        },
        reply: { account: localReplyAccount(key)!, bindingId: binding }
      })
      if (result.outcome !== 'accepted') {
        // Whoever was faster says so in the post.
        const isOver = result.outcome === 'refused' && result.reason === 'prompt_not_pending'
        return { note: isOver ? CLOSED : UNSURE }
      }
      this.cards.drop(card)
      const end = promptCardPressed(choice.label, sender.name ?? sender.id, card.isApproval)
      return { post: { text: this.withEnd(card, end), buttons: [] } }
    } finally {
      over.resolve()
    }
  }

  private withEnd({ externalId, text = '' }: Card, end: string): string {
    const { account } = parsePluginConversation(externalId)
    const limits = this.deps.outbox.connectionOf(account)?.limits.text
    const line = (limits && cutPosts(escapePostText(end), limits)[0]) ?? ''
    const room = limits ? limits.max - unitOf(limits).size(line) - 2 : 0
    const head = limits && room > 0 ? cutPosts(text, { ...limits, max: room })[0] : undefined
    return [head, line].filter(Boolean).join('\n\n')
  }

  /** Says in the chat how a question ended, and takes its buttons away. */
  private async end(card: Card, why: PromptCardRetirement): Promise<void> {
    const { externalId, at, text } = card
    const live = this.deps.outbox.connectionOf(parsePluginConversation(externalId).account)
    if (at.message && text !== undefined && live?.can.includes('edit')) {
      const change = { text: this.withEnd(card, promptCardEnd(why)), buttons: [] }
      if ((await live.edit({ ...at, message: at.message }, change)).kind === 'done') {
        return
      }
    }
    if (why.kind === 'answered') {
      await this.say(externalId, '✓ Answered in Orca')
    }
  }

  private ops({ conversation }: ConversationEvent): PromptCardOps<Card> {
    let card: Card | null = null
    return {
      post: async (prompt) => {
        const token = randomBytes(6).toString('hex')
        const posted = this.post(conversation, prompt, token)
        this.onTheWay.set(token, posted)
        try {
          card = await posted
          return card
        } finally {
          this.onTheWay.delete(token)
        }
      },
      onShown: (promptId) => {
        if (!card?.isUnsure) {
          this.deps.seam()?.promptShown?.(conversation, promptId)
        }
      },
      retire: this.retire
    }
  }

  /** Waits for nothing: the next question must not hang on a change of this one. */
  private readonly retire: PromptCardOps<Card>['retire'] = async (cards, why) => {
    for (const card of cards) {
      void this.end(card, why).catch((error: unknown) =>
        console.warn('[chat-apps] could not close a question', error)
      )
    }
  }

  private linkedTo(conversation: ConversationEvent['conversation']): string | undefined {
    return this.deps.seam()?.linkedChat(conversation)?.sessionId
  }

  private async post(
    conversation: ConversationEvent['conversation'],
    prompt: ConnectorPrompt,
    token: string
  ): Promise<Card | null> {
    const { externalId } = conversation
    const { kind, account, chat: first } = parsePluginConversation(externalId)
    const isDirect = kind === 'direct'
    const { state, outbox } = this.deps
    await state.ready()
    const { masked, text, how: elsewhere } = connectorPromptText(prompt, isDirect)
    const choices = takesTypedChoice(prompt) ? prompt.options : undefined
    const takesWords = choices || (prompt.kind === 'unsupported' && prompt.byReply)
    const asksIn = this.linkedTo(conversation)
    const limits = outbox.connectionOf(account)?.limits
    const isApproval = prompt.kind === 'approval'
    // An approval, or something that Orca itself asks.
    const decides = !masked && prompt.kind !== 'unsupported' && !choices ? prompt : undefined
    const whole = decides && limits ? await approvalInOnePost(decides, text, limits.text) : null
    const options = choices ?? (whole ? decides?.options : undefined) ?? []
    const buttons = buttonsOf(options, limits?.buttons?.max, token, isApproval)
    const list = meaningsOf(choices)
    const how = takesWords
      ? howToAnswer(isDirect, state.datesAll(account), choices !== undefined)
      : elsewhere
    const shown = decides ? (whole ?? NOT_SHOWN) : text
    const inWords = masked ? text : [shown, list, how].filter(Boolean).join('\n\n')
    const beside = decides || isAllOnButtons(options) ? shown : `${shown}\n\n${list}`
    const pressed = buttons && (await this.say(externalId, beside, { asksIn, buttons }))
    const hasButtons = pressed !== undefined && pressed.kind !== 'never'
    const byReply = inReply(buttons ? null : whole, options, token, limits, isDirect)
    const result = hasButtons
      ? pressed
      : await this.say(externalId, byReply?.said ?? inWords, { asksIn })
    const { chat = state.chatNow(account, first) } = result
    if (chat !== state.chatNow(account, first)) {
      // The group got its new id meanwhile, and nobody can answer in the old one.
      return this.post(conversation, prompt, token)
    }
    // It may be there, so it is not asked again.
    const isUnsure = result.kind === 'unknown'
    if (result.kind !== 'done' && !isUnsure) {
      this.askLater(account, result)
      throw new Error(`the chat app did not take it: ${result.kind}`)
    }
    if (masked || (isUnsure && !hasButtons)) {
      return null
    }
    const { post, ...where } = arrived(result, chat)
    if ((takesWords || byReply) && post) {
      state.asked(account, chat, post)
      // Not awaited: somebody may answer at once.
      void state.saved().catch(() => undefined)
    }
    return {
      token,
      externalId,
      promptId: prompt.promptId,
      ...where,
      ...(hasButtons ? { text: result.post, buttons } : byReply?.card),
      choices,
      options,
      isApproval,
      isTyped: byReply !== undefined,
      isAside: isAsyncQuestionPrompt(prompt),
      isUnsure
    }
  }

  private say(
    externalId: string,
    text: string,
    options: Omit<ChatAppSayOptions, 'joins' | 'replyTo'> = {}
  ) {
    const { account } = parsePluginConversation(externalId)
    return this.deps.outbox.say(account, externalId, text, { joins: true, ...options })
  }
}
