import type { Bot } from '#shared/bot-types'
import { PrioritySemaphore } from '#shared/concurrency/priority-semaphore'
import type {
  ConnectorAsker,
  ConnectorContextItem
} from '#shared/connectors/connector-cloud-contract'
import { pluginConversationId, pluginIdPart } from '#shared/connectors/plugin-chat-accounts'
import type { ChatIncoming, ChatSeen } from '#shared/plugins/workers/plugin-chat-protocol'
import { sliceAtCodeUnitLimit } from '#shared/text/surrogate-safe-text-slice'
import { deliveryNote, WORDLESS_MENTION_NOTE } from '../../connector-cloud/connector-delivery-notes'
import { formatInboundPromptWithAttachments } from '../../external-conversations/connector-inbound-attachments'
import type { ExternalConversationHost } from '../../external-conversations/external-conversation-host'
import type { ExternalConversationSeam } from '../../external-conversations/external-conversation-seam'
import type { ConnectorStartInput } from '../../external-conversations/external-conversation-types'
import { deliverLocalMessage } from '../../external-conversations/local-connector-admission'
import { localReplyAccount } from '../../external-conversations/local-connector-replies'
import { claimedGreeting } from '../../local-connectors/claim-codes'
import {
  localConnectorContextItem,
  LocalConnectorAdmission
} from '../../local-connectors/admission'
import type { DiscardableReplyJournal } from '../../local-connectors/disconnect-replies'
import { isTooOldToAnswer } from '../../local-connectors/message-age'
import { RecentMessages } from '../../local-connectors/recent-messages'
import {
  canActOnLocalConversation,
  quotedAuthorAccess,
  type SenderRole
} from '../../local-connectors/sender-role'
import type { PluginChatConnection } from '../workers/parent-process/plugin-worker-chat-connections'
import { saveChatAppFiles, type ChatAppFiles } from './chat-app-files'
import { readChatAppHistory } from './chat-app-history'
import type { ChatAppOutbox } from './chat-app-outbox'
import type { ChatAppQuestions } from './chat-app-questions'
import type { ChatAppStateStore } from './chat-app-state-store'
import { readTags, tagNote, withoutAgentTags } from './chat-app-tags'
import type { ChatAppWorkingPosts } from './chat-app-working-posts'

/** Chats that start at the same time; each may have to start an agent. */
const MOST_AT_ONCE = 8
const QUOTE_MAX_CHARS = 8_000

/** The account a message came in on. */
export type ChatAppInboxAccount = {
  /** Its id in the bot's record. */
  id: string
  /** Another one after each new connect by the owner, unlike `id`. */
  binding: string
  botId: string
  appName: string
  me: string
  /** Null until somebody proved to be the owner. */
  owner: string | null
}

export type ChatAppInboxDeps = {
  state: ChatAppStateStore
  bot: (botId: string) => Bot | undefined
  seam: () => ExternalConversationSeam | null
  host: () => ExternalConversationHost
  /** Where plugins write the files of messages; nothing stays there. */
  filesFolder: string
  /** Opens the chats of this computer first, if nobody has yet. */
  journal: () => Promise<DiscardableReplyJournal | null>
  outbox: ChatAppOutbox
  questions: ChatAppQuestions
  working: ChatAppWorkingPosts
  now?: () => number
}

type Heard = Pick<ChatIncoming, 'id' | 'sender' | 'text' | 'sentAt'>
/** A message that somebody may ask, and what the assistant is told with it. */
type Asked = {
  account: ChatAppInboxAccount
  bot: Bot
  message: ChatIncoming
  /** What the message is about: the one it answers, or the start of its thread. */
  quoted: ChatIncoming['replyTo']
  /** The start of the thread, when the message answers another one of it. */
  opening: ChatIncoming['threadStart']
  text: string
  isGroup: boolean
  earlier: Heard[]
  /** In a group: the assistant is in this conversation already. */
  ongoing: boolean
  /** The app could not tell what was said before. */
  isCut?: true
  role: SenderRole
}

/** `isLinked`: the chat has read the start of its thread already. */
function aboutWhat({ replyTo, threadStart }: ChatIncoming, isLinked: boolean) {
  const start = isLinked ? undefined : threadStart
  const isSame = replyTo?.id === start?.id
  const quoted =
    isSame && start ? { ...start, files: start.files ?? replyTo?.files } : (replyTo ?? start)
  const plain = <Q extends { text?: string }>(quote: Q | undefined) =>
    quote?.text ? { ...quote, text: withoutAgentTags(quote.text) } : quote
  return {
    quoted: plain(quoted),
    opening: isSame || !replyTo ? undefined : plain(start),
    hasWords: [quoted, start].some((words) => words?.text?.trim() || words?.files?.length)
  }
}

/** What becomes of a message in a plugin's chat app: who may ask, which chat it goes to, and what of
 *  it is kept. Resolving tells the chat app that Orca has it. */
export class ChatAppInbox {
  private readonly admission: LocalConnectorAdmission
  private readonly recent = new Map<string, RecentMessages<Heard>>()
  /** Conversations that got a message on a connection: what came later there is in `recent`. */
  private readonly current = new WeakMap<PluginChatConnection, Set<string>>()
  private readonly starts = new PrioritySemaphore(MOST_AT_ONCE)

  constructor(private readonly deps: ChatAppInboxDeps) {
    this.admission = new LocalConnectorAdmission('plugin', { now: deps.now })
  }

  /** `claim`: looks whether a direct message holds the pair code. */
  async received(
    account: ChatAppInboxAccount,
    message: ChatIncoming,
    claim: () => Promise<boolean>
  ): Promise<void> {
    const { state } = this.deps
    await state.ready()
    const isNew = !state.wasTaken(account.id, message.chat.id, message.id)
    await this.decide(account, message, claim)
    if (isNew) {
      state.passed(account.id, message)
    }
    // Also again: the write that made it safe may have failed the first time.
    await state.saved()
  }

  private async decide(
    account: ChatAppInboxAccount,
    message: ChatIncoming,
    claim: () => Promise<boolean>
  ): Promise<void> {
    const { state, now = Date.now } = this.deps
    const { chat, sender, thread, addressed } = message
    const bot = this.deps.bot(account.botId)
    const seam = this.deps.seam()
    if (!bot || !seam) {
      throw new Error('Orca cannot take messages right now')
    }
    this.deps.questions.watch()
    const isGroup = state.isGroup(account.id, chat)
    if (state.wasTaken(account.id, chat.id, message.id)) {
      return
    }
    const text = message.text.trim()
    const mentioned = isGroup && addressed === 'me'
    const author = { id: sender.id, name: sender.name, fromBot: sender.bot }
    if (
      this.admission.isIgnoredSender(author, {
        botSenderId: account.me,
        namedInGroup: mentioned
      }) ||
      (message.sentAt !== undefined && isTooOldToAnswer(message.sentAt, isGroup, now()))
    ) {
      state.take(account.id, chat.id, message.id, null, now())
      return
    }
    if (account.owner === null) {
      if (!isGroup && (await claim())) {
        const { externalId } = this.conversationOf(account.id, message, isGroup)
        const greeting = claimedGreeting(sender.name ?? sender.id, bot.name)
        void this.deps.outbox.say(account.id, externalId, greeting)
      }
      state.take(account.id, chat.id, message.id, null, now())
      return
    }
    state.met(account.id, sender, chat.id)
    const inChain = isGroup && thread === undefined
    const { externalId, known } = this.conversationOf(account.id, message, isGroup)
    const key = { source: 'plugin' as const, externalId }
    const isLinked = seam.linkedChat(key, bot.id) !== null
    const ongoing = isGroup && isLinked
    const { quoted, opening, hasWords } = aboutWhat(message, isLinked)
    const decision = await this.admission.evaluateThread(bot, account.owner, {
      accountId: account.id,
      place: {
        kind: isGroup ? 'group' : 'dm',
        chatId: chat.id,
        ...(isGroup ? { externalId } : {}),
        ...(ongoing ? { threadId: externalId } : {})
      },
      author,
      text,
      hasContent: Boolean(text || message.files?.length || mentioned || hasWords),
      mentioned,
      addressedToOther: addressed === 'others',
      botSenderId: account.me,
      conversationId: `${chat.id}\0${thread ?? ''}`
    })
    const place = `${chat.id}\0${thread ?? ''}`
    if (decision.kind !== 'admit') {
      if (decision.kind === 'notice') {
        const { text: notice, releaseNotice } = decision
        // The chat app need not wait until it is told.
        void this.deps.outbox
          .say(account.id, externalId, notice, { replyTo: message.id })
          .then(({ kind: told }) => told === 'later' && releaseNotice())
      }
      if (isGroup && !bot.paused && !sender.bot) {
        this.hear(account.id, place, message)
      }
      state.take(account.id, chat.id, message.id, known ? externalId : null, now())
      return
    }
    if (thread && known && !state.conversationOf(account.id, chat.id, thread)) {
      // Opened under a post of the chain, so the answer goes there as well.
      state.threadOpened(account.id, chat.id, thread, externalId)
    }
    // A chain that goes on has said it all before; whatever else is in the group is not about it.
    const earlier = isGroup && !(ongoing && inChain) ? this.heard(account.id, place) : []
    const asked: Asked = {
      account,
      bot,
      message,
      quoted,
      opening,
      text: readTags(
        { text: message.text, tags: message.tags?.filter((tag) => tag.person !== account.me) },
        (person) => state.nameIn(account.id, chat.id, person),
        (person) => state.metIn(account.id, chat.id, person)
      ).trim(),
      isGroup,
      earlier,
      ongoing,
      role: decision.role
    }
    const delivery = [chat.id, message.id].map(pluginIdPart).join('/')
    const mayAnswer = canActOnLocalConversation(bot, 'plugin', account.id, account.owner, sender.id)
    await this.handOver(seam, asked, key, delivery, mayAnswer)
    if (isGroup && inChain) {
      this.hear(account.id, place, message)
    } else {
      this.recent.get(account.id)?.places.delete(place)
    }
    state.take(account.id, chat.id, message.id, inChain || known ? externalId : null, now())
  }

  /** To the question it answers, else to the chat. */
  private async handOver(
    seam: ExternalConversationSeam,
    asked: Asked,
    key: { source: 'plugin'; externalId: string },
    delivery: string,
    mayAnswer: boolean
  ): Promise<void> {
    const { account, bot, message } = asked
    const { questions, working } = this.deps
    const isNew = !seam.receipts.known(key, delivery)
    const input = this.startInput(asked, key)
    if (isNew && (await questions.answered(seam, key, delivery, input, message, mayAnswer))) {
      return
    }
    const { chat, thread, id } = message
    const question = { chat: chat.id, ...(thread ? { thread } : {}), message: id }
    const taken = isNew ? working.begin(account.id, key.externalId, delivery, question) : undefined
    try {
      const [files, earlier] = await Promise.all([
        this.filesOf(asked),
        this.earlierOf(asked, key.externalId)
      ])
      if (files?.notice && isNew) {
        void this.deps.outbox.say(account.id, key.externalId, files.notice, { replyTo: message.id })
      }
      const whole = this.startInput({ ...asked, ...earlier }, key, files ?? undefined)
      const live = this.deps.outbox.connectionOf(account.id)
      await this.deliver(seam, key, bot.id, delivery, whole)
      if (live) {
        this.current.set(live, (this.current.get(live) ?? new Set()).add(key.externalId))
      }
    } finally {
      taken?.()
    }
  }

  private accessOf(
    account: ChatAppInboxAccount,
    bot: Bot,
    { chat }: ChatIncoming,
    author: ChatIncoming['sender'] | undefined
  ): { noAccess?: true } {
    return author?.id === account.me
      ? {}
      : quotedAuthorAccess(bot, 'plugin', account.id, account.owner, chat.id, {
          id: author?.id,
          fromBot: author?.bot ?? false
        })
  }

  /** From the app, which also knows what was said while Orca was off or before the bot came. */
  private async earlierOf(asked: Asked, externalId: string): Promise<Partial<Asked>> {
    const { account, message, isGroup, ongoing, earlier: heard } = asked
    const { state, outbox } = this.deps
    const live = outbox.connectionOf(account.id)
    const isCurrent = live && this.current.get(live)?.has(externalId)
    if (!isGroup || (ongoing && (!message.thread || isCurrent))) {
      return {}
    }
    const said = await readChatAppHistory(live, message, account.me, { since: ongoing, heard })
    if (!said) {
      return said === null && message.thread ? { isCut: true } : {}
    }
    for (const { sender } of said) {
      if (sender.id !== account.me) {
        state.metIn(account.id, message.chat.id, sender)
      }
    }
    return { earlier: said.map((item) => ({ ...item, text: withoutAgentTags(item.text) })) }
  }

  /** Those of somebody who may not ask are only named. */
  private async filesOf(asked: Asked): Promise<ChatAppFiles | null> {
    const { account, bot, message, quoted, opening } = asked
    const { chat, thread } = message
    const placeOf = (id: string) => ({ chat: chat.id, ...(thread ? { thread } : {}), message: id })
    const others = [quoted, opening].map((other) => ({
      at: placeOf(other?.id ?? ''),
      files: other?.files,
      ...this.accessOf(account, bot, message, other?.sender)
    }))
    const all = [{ at: placeOf(message.id), files: message.files }, ...others]
    if (!all.some(({ files }) => files?.length)) {
      return null
    }
    const { outbox, filesFolder: folder, journal: ensureChat } = this.deps
    const live = outbox.connectionOf(account.id)
    const saved =
      live && (await saveChatAppFiles(live, all, { folder, agent: bot.agent, ensureChat }))
    if (!saved || outbox.connectionOf(account.id) !== live) {
      // As in an update of the plugin; the message comes again.
      throw new Error('the connection ended before the files were there')
    }
    return saved
  }

  /** `known`: it goes on in a chain, or in a thread that the app opened for one. */
  private conversationOf(
    account: string,
    { id, chat, thread, threadStart, replyTo }: ChatIncoming,
    isGroup: boolean
  ): { externalId: string; known: boolean } {
    const { state } = this.deps
    // Without a start the thread may have the id of its first message.
    const start = thread === undefined ? replyTo?.id : (threadStart?.id ?? thread)
    const chain = isGroup && start ? state.chainOf(account, chat.id, start) : undefined
    const known = (thread && state.conversationOf(account, chat.id, thread)) || chain
    if (known) {
      return { externalId: known, known: true }
    }
    const place = !isGroup
      ? { kind: 'direct' as const, id: thread }
      : thread === undefined
        ? { kind: 'reply' as const, id }
        : { kind: 'thread' as const, id: thread }
    return { externalId: pluginConversationId({ account, chat: chat.id, ...place }), known: false }
  }

  async people(account: string): Promise<ChatIncoming['sender'][]> {
    await this.deps.state.ready()
    return this.deps.state.people(account)
  }

  /** What the plugin needs to know to pass on what came meanwhile. */
  async seen(account: string): Promise<ChatSeen | undefined> {
    await this.deps.state.ready()
    return this.deps.state.seen(account)
  }

  /** From now on a chat of before may ask something, without a new message. */
  connected(): void {
    try {
      this.deps.questions.watch(true)
    } catch (error) {
      // The next message tries again; the connection must stand meanwhile.
      console.warn('[chat-apps] could not watch the chats', error)
    }
  }

  /** The owner removes the account; its connection still stands. */
  leave(account: string): Promise<void> {
    return this.deps.working.leave(account)
  }

  /** The account is gone. */
  async forget(account: string): Promise<void> {
    const { state, outbox, questions, working } = this.deps
    await state.ready()
    state.forget(account)
    this.recent.delete(account)
    this.admission.clearAccount(account)
    questions.forget(account)
    working.forget(account)
    await outbox.forget(account)
    await state.saved()
  }

  close(): void {
    this.deps.questions.close()
    this.deps.outbox.close()
    this.deps.state.close()
  }

  /** Resolves once the chat has saved the message; from there on a restart does not lose it. */
  private async deliver(
    seam: ExternalConversationSeam,
    key: { source: 'plugin'; externalId: string },
    botId: string,
    first: string,
    input: ConnectorStartInput
  ): Promise<void> {
    const { receipts } = seam
    const done = await this.starts.acquire(0)
    try {
      for (let attempt = 1; ; attempt += 1) {
        const id = attempt === 1 ? first : `${first}/${attempt}`
        const before = receipts.known(key, id)
        const result = before
          ? await receipts.recorded(key, id)
          : await deliverLocalMessage(seam, this.deps.host(), key, id, input)
        if (
          result?.outcome === 'accepted' ||
          // Told in the chat: the agent could not start, or a person stopped it.
          (result?.outcome === 'refused' &&
            (result.failure || result.reason === 'conversation_cancelled')) ||
          (result?.outcome === 'unknown' && (await this.isInChat(seam, key, botId, id)))
        ) {
          return
        }
        if (!before) {
          throw new Error(`the message was not saved: ${result?.reason}`)
        }
        // Orca quit before the chat had it, and a delivery that began never runs again.
      }
    } finally {
      done()
    }
  }

  private async isInChat(
    seam: ExternalConversationSeam,
    key: { source: 'plugin'; externalId: string },
    botId: string,
    deliveryId: string
  ): Promise<boolean> {
    const journal = await this.deps.journal()
    const account = localReplyAccount(key)
    if (!journal?.delivered || !account) {
      throw new Error('Orca cannot look into its chats right now')
    }
    const sessionId = seam.linkedChat(key, botId)?.sessionId ?? null
    return journal.delivered({ account, deliveryId, sessionId })
  }

  private startInput(
    asked: Asked,
    key: { source: 'plugin'; externalId: string },
    files?: ChatAppFiles
  ): ConnectorStartInput {
    const { account, bot, message, quoted, opening, isGroup, earlier, role } = asked
    const text = formatInboundPromptWithAttachments([asked.text], files?.lines[0] ?? [])
    const { chat, sender } = message
    const access = (author: ChatIncoming['sender'] | undefined) =>
      this.accessOf(account, bot, message, author)
    const quote = formatInboundPromptWithAttachments(
      [sliceAtCodeUnitLimit(quoted?.text?.trim() ?? '', QUOTE_MAX_CHARS)],
      files?.lines[1] ?? []
    )
    const first = formatInboundPromptWithAttachments(
      [sliceAtCodeUnitLimit(opening?.text?.trim() ?? '', QUOTE_MAX_CHARS)],
      files?.lines[2] ?? []
    )
    const before = earlier.filter(
      ({ id }) => (!quote || id !== quoted?.id) && (!first || id !== opening?.id)
    )
    const context: ConnectorContextItem[] = [
      ...(first ? [{ sender: opening?.sender, text: first }] : []),
      ...before
    ].map(({ sender: author, text: words }) =>
      author?.id === account.me
        ? { kind: 'bot', ...(author.name ? { name: author.name } : {}), text: words }
        : localConnectorContextItem(
            { userId: author?.id ?? '', name: author?.name, text: words },
            access(author).noAccess ? null : 'member'
          )
    )
    if (asked.isCut) {
      context.push({ kind: 'unreadable' })
    }
    if (quote) {
      const { name } = quoted?.sender ?? {}
      context.push({
        kind: 'quoted',
        ...(name ? { name } : {}),
        ...access(quoted?.sender),
        text: quote
      })
    }
    const asker: ConnectorAsker = {
      userId: sender.id,
      ...(sender.name ? { name: sender.name } : {}),
      role,
      ...(sender.bot ? { app: true as const } : {}),
      appName: account.appName,
      place: {
        kind: isGroup ? 'group_message' : 'direct_message',
        id: chat.name || chat.id
      },
      text,
      context
    }
    const mentioned = isGroup && message.addressed === 'me'
    const people = [sender, quoted?.sender, opening?.sender, ...before.map((item) => item.sender)]
    // In a chat of two every answer is seen.
    const tags =
      isGroup && this.deps.outbox.connectionOf(account.id)?.limits.text.mentions
        ? tagNote(people, (person) => this.deps.state.nameIn(account.id, chat.id, person))
        : null
    const about =
      !text && context.length > 0
        ? WORDLESS_MENTION_NOTE
        : deliveryNote({ mentioned, ...(text ? {} : { bareMention: true }), asker }, [], null).note
    const note = [about, tags].filter(Boolean).join('\n\n')
    return {
      agent: bot.agent,
      target: { kind: 'bot', botId: bot.id },
      prompt: text,
      asker: { ...asker, ...(note ? { note } : {}) },
      ...(files ? { images: files.images } : {}),
      reply: { account: localReplyAccount(key)!, bindingId: account.binding }
    }
  }

  private heard(account: string, place: string): Heard[] {
    return this.recent.get(account)?.places.get(place) ?? []
  }

  private hear(account: string, place: string, { id, sender, sentAt, text }: ChatIncoming): void {
    if (text.trim()) {
      const recent = this.recent.get(account) ?? new RecentMessages<Heard>()
      this.recent.set(account, recent)
      recent.push(place, recent.places.get(place) ?? [], {
        id,
        sender,
        sentAt,
        text: withoutAgentTags(text.trim())
      })
    }
  }
}
