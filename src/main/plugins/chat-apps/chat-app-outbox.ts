import { randomUUID } from 'node:crypto'
import { runKeyedSerializedOperation } from '#shared/concurrency/keyed-serialized-operations'
import type { JournalConnectorReplyRow } from '#shared/agent-session/journal/journal-connector-reply'
import type { Bot } from '#shared/bot-types'
import { parsePluginConversation } from '#shared/connectors/plugin-chat-accounts'
import type { ChatOutgoing, ChatSendResult } from '#shared/plugins/workers/plugin-chat-protocol'
import { toSafeDisplayLine } from '#shared/text/display-text-safety'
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
import type { PluginChatConnection } from '../workers/parent-process/plugin-worker-chat-connections'
import type { ChatAppInboxAccount } from './chat-app-inbox'
import { cutPosts, halvePost, toPostMarkdown } from './chat-app-post-text'
import type { ChatAppPlan, ChatAppStateStore } from './chat-app-state-store'

const PAGE_ROWS = 50
const HOUR_MS = 60 * 60_000
const DAY_MS = 24 * HOUR_MS
/** When the app does not say how long to wait. */
const LATER_MS = 15_000

export type ChatAppOwnerNotice = {
  botId: string
  /** One notice for each, so that a second one replaces the first. */
  about: string
  code: Extract<BotOwnerNoticeCode, `answer${string}`>
  appName: string
  /** What the plugin said. */
  reason?: string
  sessionId: string
}

export type ChatAppOutboxDeps = {
  state: ChatAppStateStore
  bot: (botId: string) => Bot | undefined
  /** Null while the chats of this computer are not open. */
  journal: () => Promise<DiscardableReplyJournal | null>
  tellOwner: (notice: ChatAppOwnerNotice) => void
  now?: () => number
}

type Open = { account: ChatAppInboxAccount; connection: PluginChatConnection }
type Row = JournalConnectorReplyRow & { fill: NonNullable<JournalConnectorReplyRow['fill']> }
/** `held`: only this answer waits. `wait`: also what comes after it in the conversation. */
type Outcome = 'over' | 'held' | 'wait'

/** Sends the answers of the shared outbox to the chat apps of plugins: each one as saved posts, so
 *  that nothing is sent twice and nothing is lost without a word. */
export class ChatAppOutbox {
  private readonly open = new Map<string, Open>()
  private readonly reading = new Set<string>()
  private readonly readAgain = new Set<string>()
  /** Conversations that send, and whether something new came meanwhile. */
  private readonly busy = new Map<string, boolean>()
  private readonly pauses = new Map<string, ReturnType<typeof setTimeout>>()
  /** One post at a time in each chat, also of two conversations. */
  private readonly chats = new Map<string, Promise<void>>()
  private readonly bindings = createLocalReplyBinding('plugin')

  constructor(private readonly deps: ChatAppOutboxDeps) {}

  connected(account: ChatAppInboxAccount, connection: PluginChatConnection): void {
    this.open.set(account.id, { account, connection })
    this.bindings.bind(account.id, account.binding)
    this.drain(account.id)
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
    await this.bindings.discard(account)
  }

  close(): void {
    this.open.clear()
    this.stopPauses('')
    this.bindings.clear()
  }

  /** The owner looked whether a post of the answer arrived that nobody could tell about. */
  async decide(account: string, answer: string, arrived: boolean): Promise<void> {
    const plan = this.deps.state.plan(account, answer)
    const post = plan?.posts[0]
    if (plan && post?.tried && !this.busy.has(answer.split('\0')[0]!)) {
      if (arrived) {
        plan.posts.shift()
      } else {
        post.tried = undefined
      }
      plan.unsureTold = undefined
      this.deps.state.setPlan(account, answer, plan)
      await this.deps.state.saved()
      this.drain(account)
    }
  }

  /** Something short beside the answers: a refusal or a question. Not repeated and not kept. */
  async say(
    account: string,
    externalId: string,
    text: string,
    options: { replyTo?: string; joins?: true } = {}
  ): Promise<ChatSendResult> {
    const open = this.open.get(account)
    let result: ChatSendResult = { kind: 'later' }
    for (const post of open ? cutPosts(text, open.connection.limits.text) : []) {
      result = await this.send(open!, externalId, newPost(post), options)
      if (result.kind !== 'done') {
        break
      }
    }
    return result
  }

  private drain(account: string): void {
    this.readAgain.add(account)
    if (!this.reading.has(account)) {
      this.reading.add(account)
      void this.read(account)
        .catch((error: unknown) => {
          console.warn('[chat-apps] could not read what is to be sent', error)
          this.readAgain.delete(account)
          this.pause(account, `${account}:`, LATER_MS)
        })
        .finally(() => {
          this.reading.delete(account)
          if (this.readAgain.has(account)) {
            this.drain(account)
          }
        })
    }
  }

  private async read(account: string): Promise<void> {
    while (this.readAgain.delete(account)) {
      const open = this.open.get(account)
      const journal = open && (await this.deps.journal())
      if (!open || !journal) {
        return
      }
      await this.deps.state.ready()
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
      conversations.forEach((rows, externalId) => this.start(open, journal, externalId, rows))
    }
  }

  private start(
    open: Open,
    journal: DiscardableReplyJournal,
    externalId: string,
    rows: Row[]
  ): void {
    if (this.busy.has(externalId)) {
      this.busy.set(externalId, true)
      return
    }
    if (this.pauses.has(externalId)) {
      return
    }
    this.busy.set(externalId, false)
    void this.answerAll(open, journal, rows)
      .catch((error: unknown) => {
        console.warn('[chat-apps] could not send an answer', error)
        this.pause(open.account.id, externalId, LATER_MS)
      })
      .finally(() => {
        const more = this.busy.get(externalId)
        this.busy.delete(externalId)
        if (more) {
          this.drain(open.account.id)
        }
      })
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
        return outcome === 'over'
      },
      undefined,
      ({ conversation: { externalId }, fill }) => {
        this.deps.state.setPlan(open.account.id, answerKey(externalId, fill.answerDeliveryId), null)
        notifyLocalLeaveLineTaken('plugin', externalId, fill.turnStartedAt)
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
    const age = now() - fill.filledAt
    if (age > DAY_MS) {
      if (!plan.unsureTold) {
        this.tell(open, row, plan.posts[0]!.tried ? 'answerUnsure' : 'answerTooOld')
      }
      return 'over'
    }
    if (plan.posts[0]!.tried) {
      return this.unsure(open, row, plan)
    }
    for (let post = plan.posts[0]; post; post = plan.posts[0]) {
      if (this.open.get(open.account.id) !== open) {
        return 'wait'
      }
      // Before it goes: if Orca quits now, nobody knows whether it arrived.
      post.tried = true
      state.setPlan(open.account.id, key, plan)
      try {
        await state.saved()
      } catch (error) {
        post.tried = undefined
        throw error
      }
      const result = await this.send(open, externalId, post, {
        replyTo: questionOf(row),
        joins: true
      })
      if (result.kind === 'unknown') {
        return this.unsure(open, row, plan)
      }
      if (result.kind === 'later') {
        post.tried = undefined
        const wait = Math.min(Math.max(result.afterMs ?? LATER_MS, 1_000), DAY_MS)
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
        plan.posts = []
      } else {
        plan.posts.splice(0, 1, ...(halves ?? []).map(newPost))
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
    return {
      posts:
        text === null
          ? []
          : cutPosts(await toPostMarkdown(text), open.connection.limits.text).map(newPost)
    }
  }

  private unsure(open: Open, row: Row, plan: ChatAppPlan): Outcome {
    if (!plan.unsureTold) {
      plan.unsureTold = true
      this.deps.state.setPlan(
        open.account.id,
        answerKey(row.conversation.externalId, row.fill.answerDeliveryId),
        plan
      )
      this.tell(open, row, 'answerUnsure')
    }
    return 'held'
  }

  private tell(
    { account }: Open,
    { conversation, sessionId }: Row,
    code: ChatAppOwnerNotice['code'],
    reason?: string
  ): void {
    this.deps.tellOwner({
      botId: account.botId,
      // Many of them can be too old at once, after the computer was off.
      about: code === 'answerTooOld' ? account.id : conversation.externalId,
      code,
      appName: account.appName,
      ...(reason ? { reason: toSafeDisplayLine(reason) } : {}),
      sessionId
    })
  }

  private async send(
    { account, connection }: Open,
    externalId: string,
    post: Pick<ChatOutgoing, 'id' | 'text'>,
    { replyTo, joins }: { replyTo?: string; joins?: true }
  ): Promise<ChatSendResult> {
    const { state, now = Date.now } = this.deps
    const { chat, kind, id } = parsePluginConversation(externalId)
    const isGroup = kind !== 'direct'
    const root = kind === 'reply' ? id : undefined
    return runKeyedSerializedOperation(this.chats, `${account.id}:${chat}`, async () => {
      // Asked only now: the post before may have opened it.
      const thread = root === undefined && id ? id : state.threadOf(account.id, chat, externalId)
      const question = isGroup ? (replyTo ?? root) : undefined
      const result = await connection.send({
        id: post.id,
        chat,
        text: post.text,
        ...(thread ? { thread } : {}),
        ...(question ? { replyTo: question } : {})
      })
      if (result.kind === 'done' && joins) {
        if (result.id && root !== undefined) {
          state.take(account.id, chat, result.id, externalId, now())
        }
        if (result.thread && result.thread !== thread && !(root === undefined && id)) {
          state.threadOpened(account.id, chat, result.thread, externalId)
        }
      }
      return result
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
