import { delayUnlessAborted } from '#shared/concurrency/abort-aware-delay'
import type { JournalConnectorReplyRow } from '#shared/agent-session/journal/journal-connector-reply'
import type { Bot } from '#shared/bot-types'
import { parsePluginConversation } from '#shared/connectors/plugin-chat-accounts'
import type {
  ChatDone,
  ChatIncoming,
  ChatMessageAt,
  ChatOutgoing
} from '#shared/plugins/workers/plugin-chat-protocol'
import { toSafeDisplayLine } from '#shared/text/display-text-safety'
import { sliceAtCodeUnitLimit } from '#shared/text/surrogate-safe-text-slice'
import {
  leaveLineOutdated,
  notifyLocalLeaveLineTaken
} from '../../external-conversations/external-conversation-leave-lines'
import {
  drainLocalReplies,
  localReplyText
} from '../../external-conversations/local-connector-replies'
import {
  createLocalReplyBinding,
  dropStaleBindingReplies,
  type DiscardableReplyJournal
} from '../../local-connectors/disconnect-replies'
import type { LocalFileWay, OutboundFileSendResult } from '../../local-connectors/outbound-files'
import type { PluginChatConnection } from '../workers/parent-process/plugin-worker-chat-connections'
import {
  sendChatAppFiles,
  postAt,
  threadAround,
  type ChatAppAnswerEnd,
  type ChatAppFilePlace
} from './chat-app-file-posts'
import type { ChatAppInboxAccount } from './chat-app-inbox'
import {
  answerKey,
  type ChatAppOwnerNotice,
  type ChatAppSayOptions,
  newPost,
  placeNow,
  questionOf,
  type Row
} from './chat-app-answer-rows'
import { halvePost, toPosts } from './chat-app-post-text'
import { toOpenChats } from './chat-app-open-chats'
import { sendInChat, type ChatAppOpen, type ChatAppSending } from './chat-app-post-sending'
import { keep, type ChatAppPlan, type ChatAppStateStore } from './chat-app-state-store'
import { takeTags } from './chat-app-tags'

const PAGE_ROWS = 50
const HOUR_MS = 60 * 60_000
const DAY_MS = 24 * HOUR_MS
/** When the app does not say how long to wait. */
const LATER_MS = 15_000
const DETAIL_MAX_CHARS = 120
const MOST_REMEMBERED = 200

export type ChatAppOutboxDeps = {
  state: ChatAppStateStore
  bot: (botId: string) => Bot | undefined
  /** Null while the chats of this computer are not open. */
  journal: () => Promise<DiscardableReplyJournal | null>
  tellOwner: (notice: ChatAppOwnerNotice) => void
  /** An answer is out, or all that was owed to the account has been tried. */
  drained: (account: string) => void
  now?: () => number
}

/** `post`: the text that was tried last; `sentTo`: the thread it went to; `before`: how many posts of
 *  the same text went out before it. */
type ChatAppSaid = ChatDone & { chat?: string; post?: string; sentTo?: string; before?: number }

/** `wait`: also what comes after it in the conversation. */
type Outcome = 'over' | 'wait'

/** `key`: of the answer, as its plan is saved under it. */
type Answer = { open: ChatAppOpen; row: Row; key: string; plan: ChatAppPlan }

/** Sends the answers of the shared outbox to the chat apps of plugins: each one as saved posts, so
 *  that nothing is sent twice and nothing is lost without a word. */
export class ChatAppOutbox {
  private readonly open = new Map<string, ChatAppOpen>()
  private readonly running = new Map<string, Promise<void>>()
  private readonly again = new Set<string>()
  /** Conversations that get their answers right now. */
  private readonly answering = new Map<string, Promise<void>>()
  /** What became of the last answers, for the files that follow one. */
  private readonly ends = new Map<string, ChatAppAnswerEnd>()
  /** So that a reply sent twice brings its files once; forgotten when Orca quits. */
  private readonly fileReplies = new Map<string, Promise<OutboundFileSendResult>>()
  private readonly pauses = new Map<string, ReturnType<typeof setTimeout>>()
  /** Chats that are closed, and the owner has not heard it yet. */
  private readonly untold = new Map<string, string>()
  private journal: DiscardableReplyJournal | null = null
  private readonly bindings = createLocalReplyBinding('plugin', () => () => this.journal)
  private readonly sending: ChatAppSending

  constructor(private readonly deps: ChatAppOutboxDeps) {
    const isOpen = (open: ChatAppOpen) => this.open.get(open.account.id) === open
    this.sending = { state: deps.state, now: deps.now, chats: new Map(), isOpen }
  }

  connected(account: ChatAppInboxAccount, connection: PluginChatConnection): void {
    const { state } = this.deps
    const isClosed = (chat: string) => state.isClosed(account.id, chat)
    const out = toOpenChats(connection, isClosed, (chat) => this.closes(account.id, chat))
    this.open.set(account.id, { account, connection: out })
    this.bindings.bind(account.id, account.binding)
    this.drain(account.id)
    // What closed before the account was connected.
    for (const [about, id] of this.untold) {
      if (about.startsWith(`chatClosed:${account.id}:`)) {
        this.closes(account.id, { id, kind: 'group' }).catch(() => undefined)
      }
    }
  }

  connectionOf(account: string): PluginChatConnection | undefined {
    return this.open.get(account)?.connection
  }

  /** True for a chat of two that somebody joined, as the app says now or said before. It is over for
   *  good and at once; then that is saved, and then the owner hears it, once. */
  async closes(
    account: string,
    { id, kind }: ChatIncoming['chat'],
    hasGrown = false
  ): Promise<boolean> {
    const { state, tellOwner } = this.deps
    if (!state.isReady) {
      await state.ready()
    }
    const about = `chatClosed:${account}:${id}`
    const isNew = hasGrown || (kind === 'group' && state.isDirect(account, id))
    if (isNew && state.closeChat(account, id)) {
      this.untold.set(about, id)
    }
    if (!state.isClosed(account, id)) {
      return false
    }
    await state.saved()
    const { botId, appName } = this.open.get(account)?.account ?? {}
    if (botId && appName && this.untold.delete(about)) {
      tellOwner({ botId, appName, code: 'chatClosed', about })
    }
    return true
  }

  disconnected(account: string): void {
    this.open.delete(account)
  }

  repliesFilled(): void {
    this.open.forEach((_open, account) => this.drain(account))
  }

  async forget(account: string): Promise<void> {
    this.open.delete(account)
    this.stopPauses(`${account}:`)
    // Opened first: what stays in it would go to whoever connects this account next.
    this.journal = await this.deps.journal()
    await this.bindings.discard(account)
  }

  close(): void {
    this.open.clear()
    this.stopPauses('')
    this.bindings.clear()
  }

  /** Something short beside the answers: a refusal or a question. Not repeated and not kept. */
  async say(
    account: string,
    externalId: string,
    text: string,
    { asksIn, buttons, again, ...options }: ChatAppSayOptions = {}
  ): Promise<ChatAppSaid> {
    let open = this.open.get(account)
    let result: ChatAppSaid = { kind: 'later' }
    let thread: string | undefined
    const limits = open?.connection.limits.text
    const posts = limits ? await toPosts(text, limits) : []
    for (const [index, post] of posts.entries()) {
      const isLast = index === posts.length - 1
      const next = { ...newPost(post), ...(buttons && isLast ? { buttons } : {}) }
      const send = () => sendInChat(this.sending, open!, externalId, next, { ...options, thread })
      let sent = await send()
      while (sent?.kind === 'later' && (await again?.(sent.afterMs))) {
        // Orca may have connected again meanwhile.
        open = this.open.get(account)
        sent = open ? await send() : null
      }
      // Null when it may not go any more, also as the connection is over: the rest is still missing.
      result = { ...(sent ? { ...sent, post } : { kind: 'later' as const }), before: index }
      if (result.kind === 'unknown' && asksIn) {
        this.notify(open!, 'answerUnsure', next.id, asksIn, post)
      }
      if (result.kind !== 'done') {
        break
      }
      thread ??= threadAround(result)
    }
    return result
  }

  /** The post that is changed while the assistant works; undefined when there is nothing to change. */
  async working(
    account: string,
    externalId: string,
    text: string,
    replyTo: ChatMessageAt,
    buttons?: ChatOutgoing['buttons']
  ) {
    const open = this.open.get(account)
    const working = () => ({ ...newPost(text), working: true as const })
    const options = { replyTo, joins: true as const }
    const post = { ...working(), ...(buttons ? { buttons } : {}) }
    let shown = buttons ?? []
    let result = open && (await sendInChat(this.sending, open, externalId, post, options))
    if (open && buttons && result?.kind === 'never' && result.why === 'refused') {
      shown = []
      result = await sendInChat(this.sending, open, externalId, working(), options)
    }
    if (result?.kind !== 'done' || !result.id) {
      return undefined
    }
    return { at: postAt(result.id, result), buttons: shown }
  }

  /** How files of the assistant get there; null while the account is not connected. */
  filesTo(externalId: string): LocalFileWay | null {
    const open = this.open.get(parsePluginConversation(externalId).account)
    if (!open) {
      return null
    }
    const { now = Date.now } = this.deps
    const { account, connection } = open
    const place: ChatAppFilePlace = {
      isOpen: () => this.open.get(account.id) === open,
      isPaused: () => this.pauses.has(externalId) || this.pauses.has(`${account.id}:`),
      answered: (ms) => this.answered(account.id, externalId, ms),
      send: (post, options) =>
        sendInChat(this.sending, open, externalId, post, { ...options, joins: true })
    }
    return {
      name: account.appName,
      maxBytes: connection.limits.files?.maxBytes ?? null,
      send: (files, { id, hasWords }) => {
        const key = answerKey(externalId, id)
        const endOf = hasWords ? () => this.ends.get(key) : undefined
        const sent = this.fileReplies.get(key) ?? sendChatAppFiles(place, files, now, endOf)
        keep(this.fileReplies, key, sent, MOST_REMEMBERED)
        return sent
      }
    }
  }

  /** Resolves once no answer can go out in a conversation for now, at the latest after `ms`. */
  private async answered(account: string, externalId: string, ms: number): Promise<void> {
    const over = new AbortController()
    const settle = async () => {
      let mine: Promise<void> | undefined
      do {
        this.drain(account)
        await this.running.get(account)
        mine = this.answering.get(externalId)
        await mine
      } while (mine && !over.signal.aborted)
    }
    await Promise.race([settle(), delayUnlessAborted(ms, over.signal)])
    over.abort()
  }

  /** One pass at a time, so that none sends from what it read before another one was done. */
  private drain(account: string): void {
    this.again.add(account)
    if (!this.running.has(account)) {
      this.running.set(account, this.passes(account))
    }
  }

  private async passes(account: string): Promise<void> {
    while (this.again.delete(account)) {
      try {
        await this.pass(account)
        this.deps.drained(account)
      } catch (error) {
        console.warn('[chat-apps] could not read what is to be sent', error)
        this.pause(account, `${account}:`, LATER_MS)
      }
    }
    this.running.delete(account)
  }

  private async pass(account: string): Promise<void> {
    const open = this.open.get(account)
    const journal = open && (await this.deps.journal())
    if (!open || !journal) {
      return
    }
    await this.deps.state.ready()
    // From before the reading: what these send meanwhile would still be in it.
    const busy = new Map(this.answering)
    const conversations = new Map<string, Row[]>()
    let after: string | null = null
    for (;;) {
      const page: JournalConnectorReplyRow[] = await journal.readOwed(
        `plugin:${account}`,
        after,
        PAGE_ROWS
      )
      after = page.at(-1)?.deliveryId ?? null
      const rows = await dropStaleBindingReplies(
        journal,
        page,
        open.account.binding,
        () => this.open.get(account) === open
      )
      if (!rows) {
        return
      }
      for (const row of rows) {
        const { externalId } = row.conversation
        if (row.fill) {
          const rest = conversations.get(externalId) ?? []
          conversations.set(externalId, [...rest, { ...row, fill: row.fill }])
        }
      }
      if (page.length < PAGE_ROWS) {
        break
      }
    }
    for (const [externalId, rows] of conversations) {
      if (this.answering.has(externalId)) {
        void busy.get(externalId)?.then(() => this.drain(account))
      } else if (busy.has(externalId)) {
        this.again.add(account)
      } else if (!this.pauses.has(externalId)) {
        this.answering.set(externalId, this.answerNow(open, journal, externalId, rows))
      }
    }
  }

  /** No other conversation waits for it: a big file may be under way in its chat. */
  private async answerNow(
    open: ChatAppOpen,
    journal: DiscardableReplyJournal,
    externalId: string,
    rows: Row[]
  ): Promise<void> {
    try {
      await this.answerAll(open, journal, rows)
    } catch (error) {
      console.warn('[chat-apps] could not send an answer', error)
      this.pause(open.account.id, externalId, LATER_MS)
    }
    this.answering.delete(externalId)
    this.deps.drained(open.account.id)
  }

  private async answerAll(
    open: ChatAppOpen,
    journal: DiscardableReplyJournal,
    rows: Row[]
  ): Promise<void> {
    let waits = false
    await drainLocalReplies(
      journal,
      `plugin:${open.account.id}`,
      'plugin',
      rows.toSorted((a, b) => a.fill.filledAt - b.fill.filledAt),
      async (first) => {
        const outcome = waits ? 'wait' : await this.answer(open, first)
        waits = outcome === 'wait'
        const key = answerKey(first.conversation.externalId, first.fill.answerDeliveryId)
        if (!waits && !this.ends.has(key)) {
          const { thread, alone } = this.deps.state.plan(open.account.id, key) ?? {}
          keep(this.ends, key, { kind: 'sent', thread, alone }, MOST_REMEMBERED)
        }
        return outcome === 'over'
      },
      undefined,
      ({ conversation: { externalId }, fill }) => {
        this.deps.state.setPlan(open.account.id, answerKey(externalId, fill.answerDeliveryId), null)
        notifyLocalLeaveLineTaken('plugin', externalId, fill.turnStartedAt)
        this.deps.drained(open.account.id)
      }
    )
  }

  private async answer(open: ChatAppOpen, row: Row): Promise<Outcome> {
    const { state } = this.deps
    const { externalId } = row.conversation
    const key = answerKey(externalId, row.fill.answerDeliveryId)
    const plan = state.plan(open.account.id, key) ?? (await this.newPlan(open, row))
    if (plan.posts.length === 0) {
      return 'over'
    }
    const answer: Answer = { open, row, key, plan }
    if (plan.posts[0]!.tried) {
      await this.unsure(open, row, plan)
    }
    for (let post = plan.posts[0]; post; post = plan.posts[0]) {
      const next = { ...post, ...takeTags(post.text, open.connection.limits.text.mentions) }
      const result = await sendInChat(this.sending, open, externalId, next, {
        replyTo: questionOf(row),
        joins: true,
        thread: plan.thread,
        alone: plan.alone,
        before: () => this.markTried(answer, post)
      })
      if (!result) {
        if (this.open.get(open.account.id) !== open) {
          return 'wait'
        }
        this.tell(open, row, 'answerTooOld')
        keep(this.ends, key, { kind: 'refused' }, MOST_REMEMBERED)
        return 'over'
      }
      if (result.alone) {
        plan.alone = true
        plan.thread = undefined
      }
      if (result.kind === 'unknown') {
        await this.unsure(open, row, plan)
        continue
      }
      if (result.kind === 'later') {
        post.tried = undefined
        this.putOff(answer, result.afterMs)
        await state.saved()
        return 'wait'
      }
      const halves =
        result.kind === 'never' && result.why === 'too-long' ? halvePost(post.text) : null
      if (result.kind === 'never' && !halves) {
        this.giveUp(answer, result.text)
        plan.posts = []
      } else {
        plan.posts.splice(0, 1, ...(halves ?? []).map(newPost))
        plan.thread ??= result.kind === 'done' ? threadAround(result) : undefined
      }
      state.setPlan(open.account.id, key, plan)
      await state.saved()
    }
    return 'over'
  }

  /** Right before a post goes. False when the answer is too old for it. */
  private async markTried(
    { open, row, key, plan }: Answer,
    post: ChatAppPlan['posts'][number]
  ): Promise<boolean> {
    const { state, now = Date.now } = this.deps
    if (now() - row.fill.filledAt > DAY_MS) {
      return false
    }
    // If Orca quits now, nobody knows whether it arrived.
    post.tried = true
    state.setPlan(open.account.id, key, plan)
    try {
      await state.saved()
    } catch (error) {
      post.tried = undefined
      throw error
    }
    return true
  }

  /** The app takes it later; the owner hears once that it takes over an hour. */
  private putOff({ open, row, key, plan }: Answer, afterMs = LATER_MS): void {
    const { state, now = Date.now } = this.deps
    const age = now() - row.fill.filledAt
    const wait = Math.max(Math.min(afterMs, DAY_MS - age), 1_000)
    if (!plan.lateTold && age + wait > HOUR_MS) {
      plan.lateTold = true
      this.tell(open, row, 'answerLate')
    }
    state.setPlan(open.account.id, key, plan)
    this.pause(open.account.id, row.conversation.externalId, wait)
  }

  /** The app never takes it. In a closed chat the owner knows already. */
  private giveUp({ open, row, key }: Answer, text: string | undefined): void {
    const { chat } = parsePluginConversation(row.conversation.externalId)
    if (!this.deps.state.isClosed(open.account.id, chat)) {
      this.tell(open, row, 'answerRefused', text)
    }
    keep(this.ends, key, { kind: 'refused', text }, MOST_REMEMBERED)
  }

  private async newPlan(open: ChatAppOpen, row: Row): Promise<ChatAppPlan> {
    const { externalId } = row.conversation
    const text = leaveLineOutdated({ source: 'plugin', externalId }, row)
      ? null
      : localReplyText(row.fill, this.deps.bot(open.account.botId)?.name)
    const { home } = placeNow(this.deps.state, externalId)
    const nameOf = (person: string) => this.deps.state.nameIn(open.account.id, home, person)
    return {
      posts:
        text === null ? [] : (await toPosts(text, open.connection.limits.text, nameOf)).map(newPost)
    }
  }

  /** Counts as sent: it could appear twice, and the rest must not wait for it. */
  private async unsure(open: ChatAppOpen, row: Row, plan: ChatAppPlan): Promise<void> {
    const { id, text } = plan.posts[0]!
    // First, as a save that fails must not swallow it. By post, as of the same answer only one is shown.
    this.notify(open, 'answerUnsure', id, row.sessionId, takeTags(text).text)
    plan.posts.shift()
    const key = answerKey(row.conversation.externalId, row.fill.answerDeliveryId)
    keep(this.ends, key, { kind: 'unknown' }, MOST_REMEMBERED)
    this.deps.state.setPlan(open.account.id, key, plan)
    await this.deps.state.saved()
  }

  private tell(
    open: ChatAppOpen,
    { conversation, fill, sessionId }: Row,
    code: ChatAppOwnerNotice['code'],
    detail?: string
  ): void {
    const answer = answerKey(conversation.externalId, fill.answerDeliveryId)
    // Many of them can be too old at once, after the computer was off.
    this.notify(open, code, code === 'answerTooOld' ? open.account.id : answer, sessionId, detail)
  }

  private notify(
    { account }: ChatAppOpen,
    code: ChatAppOwnerNotice['code'],
    about: string,
    sessionId: string,
    detail?: string
  ): void {
    this.deps.tellOwner({
      botId: account.botId,
      about: `${code}:${about}`,
      code,
      appName: account.appName,
      ...(detail
        ? { detail: sliceAtCodeUnitLimit(toSafeDisplayLine(detail), DETAIL_MAX_CHARS) }
        : {}),
      sessionId
    })
  }

  private pause(account: string, conversation: string, ms: number): void {
    clearTimeout(this.pauses.get(conversation))
    const timer = setTimeout(() => {
      this.pauses.delete(conversation)
      this.drain(account)
    }, ms)
    timer.unref?.()
    this.pauses.set(conversation, timer)
  }

  private stopPauses(prefix: string): void {
    for (const [conversation, timer] of this.pauses) {
      if (conversation.startsWith(prefix)) {
        clearTimeout(timer)
        this.pauses.delete(conversation)
      }
    }
  }
}
