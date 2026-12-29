import type { Bot } from '#shared/bot-types'
import { PrioritySemaphore } from '#shared/concurrency/priority-semaphore'
import { pluginConversationId, pluginIdPart } from '#shared/connectors/plugin-chat-accounts'
import type {
  ChatIncoming,
  ChatPress,
  ChatPressed,
  ChatSeen
} from '#shared/plugins/workers/plugin-chat-protocol'
import type { ExternalConversationHost } from '../../external-conversations/external-conversation-host'
import type { ExternalConversationSeam } from '../../external-conversations/external-conversation-seam'
import type { ConnectorStartInput } from '../../external-conversations/external-conversation-types'
import { deliverLocalMessage } from '../../external-conversations/local-connector-admission'
import { localReplyAccount } from '../../external-conversations/local-connector-replies'
import { claimedGreeting } from '../../local-connectors/claim-codes'
import { LocalConnectorAdmission } from '../../local-connectors/admission'
import type { DiscardableReplyJournal } from '../../local-connectors/disconnect-replies'
import { isTooOldToAnswer } from '../../local-connectors/message-age'
import { withGroupIdsNow } from '../../local-connectors/moved-groups'
import { RecentMessages } from '../../local-connectors/recent-messages'
import { canActOnLocalConversation, quotedAuthorAccess } from '../../local-connectors/sender-role'
import type { PluginChatConnection } from '../workers/parent-process/plugin-worker-chat-connections'
import { saveChatAppFiles, type ChatAppFiles } from './chat-app-files'
import { overheardText } from './chat-app-forwards'
import { readChatAppHistory } from './chat-app-history'
import type { ChatAppOutbox } from './chat-app-outbox'
import type { ChatAppQuestions } from './chat-app-questions'
import { startInputOf, type Asked, type Heard } from './chat-app-start-input'
import type { ChatAppStateStore } from './chat-app-state-store'
import { readTags, withoutAgentTags } from './chat-app-tags'
import type { ChatAppWorkingPosts } from './chat-app-working-posts'

/** Chats that start at the same time; each may have to start an agent. */
const MOST_AT_ONCE = 8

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
  press: (account: ChatAppInboxAccount, press: ChatPress) => Promise<ChatPressed>
  now?: () => number
}

/** `isLinked`: the chat has read the start of its thread already. */
function aboutWhat({ replyTo, threadStart, forwarded = [] }: ChatIncoming, isLinked: boolean) {
  const start = isLinked ? undefined : threadStart
  const isSame = replyTo?.id === start?.id
  const quoted =
    isSame && start ? { ...start, files: start.files ?? replyTo?.files } : (replyTo ?? start)
  const plain = <Q extends { text?: string }>(quote: Q | undefined) =>
    quote?.text ? { ...quote, text: withoutAgentTags(quote.text) } : quote
  return {
    quoted: plain(quoted),
    opening: isSame || !replyTo ? undefined : plain(start),
    hasWords: [quoted, start, ...forwarded].some(
      (words) => words?.text?.trim() || words?.files?.length
    )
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
    told: ChatIncoming,
    claim: () => Promise<boolean>
  ): Promise<void> {
    const { state } = this.deps
    await state.ready()
    const message = this.inOrca(account.id, told)
    // Its chat of two may have had it before somebody joined there.
    const wasTaken = [message, told].some((each) =>
      state.wasTaken(account.id, each.chat.id, each.id)
    )
    if (!wasTaken) {
      await this.decide(account, message, claim)
      state.passed(account.id, message)
    }
    // Also again: the write that made it safe may have failed the first time.
    await state.saved()
  }

  /** The group goes on under a new id; false when Orca does not take that. */
  async moved(account: string, from: string, to: string): Promise<boolean> {
    const { state, questions } = this.deps
    await state.ready()
    const before = state.idInOrca(account, from)
    const now = state.idInOrca(account, to)
    const isNew = state.moved(account, before, now)
    // Also again: the write that made it safe may have failed the first time.
    await state.saved()
    const home = state.homeOf(account, now)
    if (isNew) {
      this.askAgain(() => questions.moved(account, home))
    }
    return home === state.homeOf(account, before)
  }

  /** Somebody joined a chat of two, and nobody wrote there since. */
  async grew(account: string, chat: string): Promise<void> {
    const { state } = this.deps
    await state.ready()
    state.grew(account, chat)
    await state.saved()
  }

  /** In a group that was a chat of two, nothing of before comes along: no quote that Orca did not get
   *  in the group, and no message that still counts as written to the bot alone. */
  private inOrca(account: string, message: ChatIncoming): ChatIncoming {
    const { state } = this.deps
    const chat = state.inOrca(account, message.chat)
    if (chat.id === message.chat.id) {
      return message
    }
    const known = <Q extends { id?: string }>(quote: Q): Q =>
      quote.id && state.wasTaken(account, chat.id, quote.id)
        ? quote
        : { ...quote, sender: undefined, text: undefined, files: undefined }
    const { replyTo, threadStart } = message
    return {
      ...message,
      chat,
      addressed: message.chat.kind === 'direct' ? 'nobody' : message.addressed,
      replyTo: replyTo?.id ? known(replyTo) : undefined,
      threadStart: threadStart && known(threadStart)
    }
  }

  private async decide(
    account: ChatAppInboxAccount,
    message: ChatIncoming,
    claim: () => Promise<boolean>
  ): Promise<void> {
    const { state, now = Date.now } = this.deps
    const { chat, sender, thread, addressed } = message
    const home = state.homeOf(account.id, chat.id)
    const saved = this.deps.bot(account.botId)
    const bot = saved && withGroupIdsNow(saved, 'plugin', state.movedGroups)
    const seam = this.deps.seam()
    if (!bot || !seam) {
      throw new Error('Orca cannot take messages right now')
    }
    this.deps.questions.watch()
    const isGroup = state.isGroup(account.id, chat)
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
    state.isWith(account.id, chat.id, sender.id)
    if (account.owner === null) {
      if (!isGroup && (await claim())) {
        const { externalId } = this.conversationOf(account.id, message, isGroup)
        const greeting = claimedGreeting(sender.name ?? sender.id, bot.name)
        void this.deps.outbox.say(account.id, externalId, greeting)
      }
      state.take(account.id, chat.id, message.id, null, now())
      return
    }
    state.met(account.id, sender, home)
    const inChain = isGroup && thread === undefined
    const { externalId, known } = this.conversationOf(account.id, message, isGroup)
    const key = { source: 'plugin' as const, externalId }
    const isLinked = seam.linkedChat(key, bot.id) !== null
    const ongoing = isGroup && isLinked
    const { quoted, opening, hasWords } = aboutWhat(message, isLinked)
    const place = `${home}\0${thread ?? ''}`
    const decision = await this.admission.evaluateThread(bot, account.owner, {
      accountId: account.id,
      place: {
        kind: isGroup ? 'group' : 'dm',
        chatId: state.chatNow(account.id, home),
        ...(isGroup ? { externalId } : {}),
        ...(ongoing ? { threadId: externalId } : {})
      },
      author,
      text,
      hasContent: Boolean(text || message.files?.length || mentioned || hasWords),
      mentioned,
      addressedToOther: addressed === 'others',
      botSenderId: account.me,
      conversationId: place
    })
    if (decision.kind !== 'admit') {
      if (decision.kind === 'notice') {
        const { text: notice, releaseNotice } = decision
        // The chat app need not wait until it is told.
        void this.deps.outbox
          .say(account.id, externalId, notice, { replyTo: { chat: chat.id, message: message.id } })
          .then(({ kind: told }) => told === 'later' && releaseNotice())
      }
      if (isGroup && !bot.paused && !sender.bot) {
        this.hear(account.id, place, message)
      }
      state.take(account.id, chat.id, message.id, known ? externalId : null, now())
      return
    }
    if (thread && known && !state.conversationOf(account.id, home, thread)) {
      // Opened under a post of the chain, so the answer goes there as well.
      state.threadOpened(account.id, home, thread, externalId)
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
        message,
        account.me,
        (person) => state.nameIn(account.id, home, person),
        (person) => state.metIn(account.id, home, person)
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
    if (isNew && (await this.typed(account, key.externalId, message, mayAnswer))) {
      return
    }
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
        void this.deps.outbox.say(account.id, key.externalId, files.notice, { replyTo: question })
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

  /** Allow, Deny and Stop in an app without buttons: a reply to that very post, by the rules of a
   *  press. */
  private async typed(
    account: ChatAppInboxAccount,
    externalId: string,
    message: ChatIncoming,
    mayAnswer: boolean
  ): Promise<boolean> {
    const { outbox, questions, working, press } = this.deps
    const live = outbox.connectionOf(account.id)
    const typed = working.typed(externalId, message) ?? questions.typed(externalId, message)
    // Nobody hears how to answer who may not.
    if (typed === null || (typeof typed === 'string' && !mayAnswer)) {
      return false
    }
    const { note, post } = typeof typed === 'string' ? { note: typed } : await press(account, typed)
    if (typeof typed !== 'string' && post && live?.can.includes('edit')) {
      void live.edit(typed.at, post)
    }
    if (note) {
      void outbox.say(account.id, externalId, note, { joins: true })
    }
    return true
  }

  private accessOf(
    account: ChatAppInboxAccount,
    bot: Bot,
    { chat }: ChatIncoming,
    author: Partial<ChatIncoming['sender']> | undefined
  ): { noAccess?: true } {
    const { state } = this.deps
    // The group may have moved while the message was read, so both with the ids of now.
    const now = state.chatNow(account.id, chat.id)
    return author?.id === account.me
      ? {}
      : quotedAuthorAccess(
          withGroupIdsNow(bot, 'plugin', state.movedGroups),
          'plugin',
          account.id,
          account.owner,
          now,
          {
            id: author?.id,
            fromBot: author?.bot ?? false
          }
        )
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
        state.metIn(account.id, state.homeOf(account.id, message.chat.id), sender)
      }
    }
    return { earlier: said.map((item) => ({ ...item, text: overheardText(item) })) }
  }

  /** Those of somebody who may not ask are only named. */
  private async filesOf(asked: Asked): Promise<ChatAppFiles | null> {
    const { account, bot, message, quoted, opening } = asked
    const { chat, thread } = message
    const placeOf = (id: string) => ({ chat: chat.id, ...(thread ? { thread } : {}), message: id })
    const others = [quoted, opening].map((other) => ({
      at: placeOf(other?.id ?? message.id),
      files: other?.files,
      ...this.accessOf(account, bot, message, other?.sender)
    }))
    const own = [message, ...(message.forwarded ?? [])].flatMap((part) => part.files ?? [])
    const all = [{ at: placeOf(message.id), files: own }, ...others]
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
    const home = state.homeOf(account, chat.id)
    // Without a start the thread may have the id of its first message.
    const start = thread === undefined ? replyTo?.id : (threadStart?.id ?? thread)
    const chain = isGroup && start ? state.chainOf(account, chat.id, start) : undefined
    const known = (thread && state.conversationOf(account, home, thread)) || chain
    if (known) {
      return { externalId: known, known: true }
    }
    const place = !isGroup
      ? { chat: home, kind: 'direct' as const, id: thread }
      : thread === undefined
        ? // Under the id of now: after a move another message can have the same number.
          { chat: chat.id, kind: 'reply' as const, id }
        : { chat: home, kind: 'thread' as const, id: thread }
    return { externalId: pluginConversationId({ account, ...place }), known: false }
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
    this.askAgain(() => this.deps.questions.watch(true))
  }

  /** The next message tries again; the connection must stand meanwhile. */
  private askAgain(watch: () => void): void {
    try {
      watch()
    } catch (error) {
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
    const { account, bot, message } = asked
    const canTag = this.deps.outbox.connectionOf(account.id)?.limits.text.mentions
    const { state } = this.deps
    const home = state.homeOf(account.id, message.chat.id)
    const nameOf = (person: string) => state.nameIn(account.id, home, person)
    const access = (author?: Partial<ChatIncoming['sender']>) =>
      this.accessOf(account, bot, message, author)
    return startInputOf(asked, key, { access, ...(canTag ? { nameOf } : {}) }, files)
  }

  private heard(account: string, place: string): Heard[] {
    return this.recent.get(account)?.places.get(place) ?? []
  }

  private hear(account: string, place: string, message: ChatIncoming): void {
    const { id, sender, sentAt } = message
    const text = overheardText(message)
    if (text) {
      const recent = this.recent.get(account) ?? new RecentMessages<Heard>()
      this.recent.set(account, recent)
      recent.push(place, recent.places.get(place) ?? [], {
        id,
        sender,
        sentAt,
        text
      })
    }
  }
}
