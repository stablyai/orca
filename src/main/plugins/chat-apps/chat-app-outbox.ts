import { randomUUID } from 'node:crypto'
import { delayUnlessAborted } from '#shared/concurrency/abort-aware-delay'
import { runKeyedSerializedOperation } from '#shared/concurrency/keyed-serialized-operations'
import type { JournalConnectorReplyRow } from '#shared/agent-session/journal/journal-connector-reply'
import type { Bot } from '#shared/bot-types'
import { parsePluginConversation } from '#shared/connectors/plugin-chat-accounts'
import type { ChatOutgoing, ChatSendResult } from '#shared/plugins/workers/plugin-chat-protocol'
import { toSafeDisplayLine } from '#shared/text/display-text-safety'
import { sliceAtCodeUnitLimit } from '#shared/text/surrogate-safe-text-slice'
import type { BotOwnerNoticeCode } from '../../bots/core/bot-owner-notice-copy'
import {
  leaveLineOutdated,
  notifyLocalLeaveLineTaken
} from '../../external-conversations/external-conversation-leave-lines'
import {
  drainLocalReplies,
  isLocalDirectDeliveryId,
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
  threadAround,
  type ChatAppAnswerEnd,
  type ChatAppFilePlace
} from './chat-app-file-posts'
import type { ChatAppInboxAccount } from './chat-app-inbox'
import { halvePost, toPosts } from './chat-app-post-text'
import { keep, type ChatAppPlan, type ChatAppStateStore } from './chat-app-state-store'
import { takeTags } from './chat-app-tags'

const PAGE_ROWS = 50
const HOUR_MS = 60 * 60_000
const DAY_MS = 24 * HOUR_MS
/** When the app does not say how long to wait. */
const LATER_MS = 15_000
const DETAIL_MAX_CHARS = 120
const MOST_REMEMBERED = 200

export type ChatAppOwnerNotice = {
  botId: string
  /** Of several notices about the same within seconds, only the first is shown. */
  about: string
  code: Extract<BotOwnerNoticeCode, `answer${string}`>
  appName: string
  /** What the plugin said, or the post that may be missing. */
  detail?: string
  sessionId: string
}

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

type Open = { account: ChatAppInboxAccount; connection: PluginChatConnection }
type Row = JournalConnectorReplyRow & { fill: NonNullable<JournalConnectorReplyRow['fill']> }
/** `wait`: also what comes after it in the conversation. */
type Outcome = 'over' | 'wait'

/** Sends the answers of the shared outbox to the chat apps of plugins: each one as saved posts, so
 *  that nothing is sent twice and nothing is lost without a word. */
export class ChatAppOutbox {
  private readonly open = new Map<string, Open>()
  private readonly running = new Map<string, Promise<void>>()
  private readonly again = new Set<string>()
  /** Conversations that get their answers right now. */
  private readonly answering = new Map<string, Promise<void>>()
  /** What became of the last answers, for the files that follow one. */
  private readonly ends = new Map<string, ChatAppAnswerEnd>()
  /** So that a reply sent twice brings its files once; forgotten when Orca quits. */
  private readonly fileReplies = new Map<string, Promise<OutboundFileSendResult>>()
  private readonly pauses = new Map<string, ReturnType<typeof setTimeout>>()
  /** One post at a time in each chat, also of two conversations. */
  private readonly chats = new Map<string, Promise<void>>()
  private journal: DiscardableReplyJournal | null = null
  private readonly bindings = createLocalReplyBinding('plugin', () => () => this.journal)

  constructor(private readonly deps: ChatAppOutboxDeps) {}

  connected(account: ChatAppInboxAccount, connection: PluginChatConnection): void {
    this.open.set(account.id, { account, connection })
    this.bindings.bind(account.id, account.binding)
    this.drain(account.id)
  }

  connectionOf(account: string): PluginChatConnection | undefined {
    return this.open.get(account)?.connection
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

  /** Something short beside the answers: a refusal or a question. Not repeated and not kept.
   *  `asksIn`: the chat with the question; the owner hears if it may not have arrived. */
  async say(
    account: string,
    externalId: string,
    text: string,
    { asksIn, ...options }: { replyTo?: string; joins?: true; asksIn?: string } = {}
  ): Promise<ChatSendResult> {
    const open = this.open.get(account)
    let result: ChatSendResult = { kind: 'later' }
    let thread: string | undefined
    for (const post of open ? await toPosts(text, open.connection.limits.text) : []) {
      const next = newPost(post)
      result = (await this.send(open!, externalId, next, { ...options, thread })) ?? result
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
  async working(account: string, externalId: string, text: string, replyTo: string) {
    const open = this.open.get(account)
    const post = { ...newPost(text), working: true as const }
    const options = { replyTo, joins: true as const }
    const result = open && (await this.send(open, externalId, post, options))
    if (result?.kind !== 'done' || !result.id) {
      return undefined
    }
    const thread = threadAround(result) ?? result.sentTo
    const { chat } = parsePluginConversation(externalId)
    return { chat, message: result.id, ...(thread ? { thread } : {}) }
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
      send: (post, options) => this.send(open, externalId, post, { ...options, joins: true })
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
    open: Open,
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
    open: Open,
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

  private async answer(open: Open, row: Row): Promise<Outcome> {
    const { state, now = Date.now } = this.deps
    const { conversation, fill } = row
    const { externalId } = conversation
    const key = answerKey(externalId, fill.answerDeliveryId)
    const plan = state.plan(open.account.id, key) ?? (await this.newPlan(open, row))
    if (plan.posts.length === 0) {
      return 'over'
    }
    if (plan.posts[0]!.tried) {
      await this.unsure(open, row, plan)
    }
    for (let post = plan.posts[0]; post; post = plan.posts[0]) {
      const next = { ...post, ...takeTags(post.text, open.connection.limits.text.mentions) }
      const result = await this.send(open, externalId, next, {
        replyTo: questionOf(row),
        joins: true,
        thread: plan.thread,
        alone: plan.alone,
        before: async () => {
          if (now() - fill.filledAt > DAY_MS) {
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
        const age = now() - fill.filledAt
        const wait = Math.max(Math.min(result.afterMs ?? LATER_MS, DAY_MS - age), 1_000)
        if (!plan.lateTold && age + wait > HOUR_MS) {
          plan.lateTold = true
          this.tell(open, row, 'answerLate')
        }
        state.setPlan(open.account.id, key, plan)
        this.pause(open.account.id, externalId, wait)
        await state.saved()
        return 'wait'
      }
      const halves =
        result.kind === 'never' && result.why === 'too-long' ? halvePost(post.text) : null
      if (result.kind === 'never' && !halves) {
        this.tell(open, row, 'answerRefused', result.text)
        keep(this.ends, key, { kind: 'refused', text: result.text }, MOST_REMEMBERED)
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

  private async newPlan(open: Open, row: Row): Promise<ChatAppPlan> {
    const { externalId } = row.conversation
    const text = leaveLineOutdated({ source: 'plugin', externalId }, row)
      ? null
      : localReplyText(row.fill, this.deps.bot(open.account.botId)?.name)
    const { chat } = parsePluginConversation(externalId)
    const nameOf = (person: string) => this.deps.state.nameIn(open.account.id, chat, person)
    return {
      posts:
        text === null ? [] : (await toPosts(text, open.connection.limits.text, nameOf)).map(newPost)
    }
  }

  /** Counts as sent: it could appear twice, and the rest must not wait for it. */
  private async unsure(open: Open, row: Row, plan: ChatAppPlan): Promise<void> {
    // First, as a save that fails must not swallow it.
    this.tell(open, row, 'answerUnsure', takeTags(plan.posts[0]!.text).text)
    plan.posts.shift()
    const key = answerKey(row.conversation.externalId, row.fill.answerDeliveryId)
    keep(this.ends, key, { kind: 'unknown' }, MOST_REMEMBERED)
    this.deps.state.setPlan(open.account.id, key, plan)
    await this.deps.state.saved()
  }

  private tell(
    open: Open,
    { conversation, fill, sessionId }: Row,
    code: ChatAppOwnerNotice['code'],
    detail?: string
  ): void {
    const answer = answerKey(conversation.externalId, fill.answerDeliveryId)
    // Many of them can be too old at once, after the computer was off.
    this.notify(open, code, code === 'answerTooOld' ? open.account.id : answer, sessionId, detail)
  }

  private notify(
    { account }: Open,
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

  /** `before`: right before it goes, when no other post of the chat is under way; false keeps it.
   *  `alone`: without the question and its thread, which are gone. `sentTo`: the thread it went to.
   *  Null when it did not go, also because the connection is over. */
  private async send(
    open: Open,
    externalId: string,
    post: Pick<ChatOutgoing, 'id' | 'text' | 'tags' | 'working' | 'files'>,
    options: {
      replyTo?: string
      joins?: true
      thread?: string
      alone?: true
      before?: () => Promise<boolean>
    }
  ): Promise<(ChatSendResult & { alone?: true; sentTo?: string }) | null> {
    const { account, connection } = open
    const { replyTo, joins, before } = options
    const { state, now = Date.now } = this.deps
    const { chat, kind, id } = parsePluginConversation(externalId)
    const root = kind === 'reply' ? id : undefined
    // A "working" post waits for nothing, and nothing waits for it.
    const queue = post.working ? post.id : `${account.id}:${chat}`
    return runKeyedSerializedOperation(this.chats, queue, async () => {
      const isOver = () => this.open.get(account.id) !== open
      if (isOver() || (before && !(await before()))) {
        return null
      }
      // Asked only now: the post before may have opened it. In a chat of two it is that answer's own.
      const known =
        root === undefined ? (id ?? options.thread) : state.threadOf(account.id, chat, externalId)
      const thread = options.alone ? options.thread : known
      const question = options.alone || kind === 'direct' ? undefined : (replyTo ?? root)
      const { id: postId, text, tags, working, files } = post
      const plain = {
        id: postId,
        chat,
        text,
        ...(tags ? { tags } : {}),
        ...(working ? { working } : {}),
        ...(files ? { files } : {})
      }
      let alone: true | undefined
      let result = await connection.send({
        ...plain,
        ...(thread ? { thread } : {}),
        ...(question ? { replyTo: question } : {})
      })
      const isGone = result.kind === 'never' && result.why === 'gone' && (thread || question)
      if (isGone && !working && !isOver()) {
        // A second upload takes as long as the first one.
        if (files && before && !(await before())) {
          return null
        }
        // Somebody may still wait for it, so it goes into the chat by itself.
        result = await connection.send(plain)
        alone = true
      }
      if (result.kind === 'done') {
        state.posted(account.id, result.sentAt)
      }
      if (result.kind === 'done' && joins && root !== undefined) {
        if (result.id) {
          state.take(account.id, chat, result.id, externalId, now())
        }
        const around = threadAround(result)
        if (around && around !== thread) {
          state.threadOpened(account.id, chat, around, externalId)
        }
      }
      return { ...result, alone, sentTo: alone ? undefined : thread }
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

const answerKey = (externalId: string, answerDeliveryId: string): string =>
  `${externalId}\0${answerDeliveryId}`

const newPost = (text: string): ChatAppPlan['posts'][number] => ({ id: randomUUID(), text })

/** The message that an answer is for; a report has none. */
function questionOf({ fill }: Row): string | undefined {
  const [, message] = fill.answerDeliveryId.split('/')
  return message && !isLocalDirectDeliveryId(fill.answerDeliveryId)
    ? decodeURIComponent(message)
    : undefined
}
