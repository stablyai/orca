import { runKeyedSerializedOperation } from '#shared/concurrency/keyed-serialized-operations'
import { withTimeout } from '#shared/concurrency/promise-timeout-fallback'
import type { ChatMessageAt, ChatSendResult } from '#shared/plugins/workers/plugin-chat-protocol'
import type { ConversationEvent } from '../../external-conversations/external-conversation-events'
import type { DiscardableReplyJournal } from '../../local-connectors/disconnect-replies'
import { turnStatusText } from '../../local-connectors/plan-steps'
import type { PluginChatConnection } from '../workers/parent-process/plugin-worker-chat-connections'
import type { ChatAppOutbox } from './chat-app-outbox'
import { cutPosts, escapePostText } from './chat-app-post-text'
import type { ChatAppStateStore } from './chat-app-state-store'

/** What a post says that the app cannot take away. */
const OVER = 'Done.'
/** Activity already comes 3 seconds apart. */
const EDIT_GAP_MS = 2_500
const RETRY_MS = 60_000
const LEAVE_MS = 3_000

/** `at`: once the app has it. */
type Post = {
  account: string
  deliveryIds: string[]
  at?: ChatMessageAt
  text?: string
  nextEditAt: number
  editing?: Promise<unknown>
}

/** The "Working on it…" post of a conversation. The answer is a post of its own, as a changed one
 *  rings nobody. Which questions are still open, the shared outbox knows. */
export class ChatAppWorkingPosts {
  private readonly posts = new Map<string, Post>()
  /** Questions on their way to the chat, so not in the outbox yet. */
  private readonly onTheWay = new Set<string>()
  private readonly cleaning = new Map<string, Promise<void>>()
  /** Accounts whose app takes nothing away just now. */
  private readonly rests = new Set<string>()

  constructor(
    private readonly deps: {
      state: ChatAppStateStore
      outbox: ChatAppOutbox
      journal: () => Promise<DiscardableReplyJournal | null>
    }
  ) {}

  /** Before the chat gets the question. Call the result once the chat has it, or never will. */
  begin(account: string, externalId: string, deliveryId: string, question: string): () => void {
    if (!this.deps.outbox.connectionOf(account)?.can.includes('edit')) {
      return () => undefined
    }
    const way = `${account}\0${deliveryId}`
    this.onTheWay.add(way)
    const running = this.posts.get(externalId)
    if (running) {
      running.deliveryIds.push(deliveryId)
      this.save(running)
    } else {
      const nextEditAt = Date.now() + EDIT_GAP_MS
      const post: Post = { account, deliveryIds: [deliveryId], nextEditAt }
      this.posts.set(externalId, post)
      void this.deps.outbox
        .working(account, externalId, turnStatusText({}), question)
        .then((at) => {
          post.at = at
          this.save(post)
          if (!at && this.posts.get(externalId) === post) {
            this.posts.delete(externalId)
          }
          this.clean(account)
        })
    }
    return () => {
      this.onTheWay.delete(way)
      this.clean(account)
    }
  }

  private save({ account, at, deliveryIds }: Post): void {
    if (at) {
      this.deps.state.setWorking(account, at, [...deliveryIds])
      // At once: after a crash only this tells where the post is.
      void this.deps.state.saved().catch(() => undefined)
    }
  }

  handle(event: ConversationEvent): void {
    const post = this.posts.get(event.conversation.externalId)
    const live = post && this.deps.outbox.connectionOf(post.account)
    if (live && event.kind === 'activity') {
      const [text] = cutPosts(escapePostText(turnStatusText(event)), live.limits.text)
      const mayEdit = live.can.includes('edit') && Date.now() >= post.nextEditAt
      if (post.at && mayEdit && text && text !== post.text) {
        post.text = text
        post.nextEditAt = Date.now() + EDIT_GAP_MS
        post.editing = live.edit(post.at, { text }).then((said) => {
          post.nextEditAt += said.kind === 'later' ? (said.afterMs ?? 0) : 0
          post.nextEditAt = said.kind === 'never' ? Infinity : post.nextEditAt
        })
      }
    } else if (post && event.kind === 'unlinked') {
      post.deliveryIds = []
      this.save(post)
      this.clean(post.account)
    } else if (post && event.kind === 'turn-ended') {
      this.clean(post.account)
    }
  }

  /** The one place that takes posts away, also what a restart left behind. No answer waits for it. */
  clean(account: string): void {
    void runKeyedSerializedOperation(this.cleaning, account, () => this.pass(account)).catch(
      (error: unknown) => console.warn('[chat-apps] could not take a post away', error)
    )
  }

  private async pass(account: string): Promise<void> {
    const { state, outbox } = this.deps
    const entries = state.workingPosts(account)
    const journal = entries.length > 0 ? await this.deps.journal() : null
    const asked = entries
      .flatMap(({ deliveryIds }) => deliveryIds)
      .filter((id) => !this.onTheWay.has(`${account}\0${id}`))
    const keys = asked.map((deliveryId) => ({ account: `plugin:${account}`, deliveryId }))
    const rows = await journal?.read(undefined, { keys })
    // What was not asked about, such as a question that came meanwhile, counts as open.
    const over = new Set(asked).difference(new Set(rows?.map(({ deliveryId }) => deliveryId)))
    for (const { statusRef: at, deliveryIds } of entries) {
      const live = outbox.connectionOf(account)
      if (!rows || !live || this.rests.has(account)) {
        return
      }
      const [conversation, post] = [...this.posts].find(([, { at: its }]) => its === at) ?? []
      if ((post?.deliveryIds ?? deliveryIds).some((id) => !over.has(id))) {
        continue
      }
      // The next question gets a post of its own.
      this.posts.delete(conversation ?? '')
      await post?.editing
      const said = await this.takeAway(live, at)
      if (said) {
        const isOver = said.kind === 'done' || said.kind === 'never'
        // Else the last one from now on, as it may never go.
        state.setWorking(account, at, isOver ? null : [])
        if (!isOver) {
          this.rest(account, said.kind === 'later' ? said.afterMs : undefined)
        }
      }
    }
  }

  private rest(account: string, ms = RETRY_MS): void {
    this.rests.add(account)
    const again = () => {
      this.rests.delete(account)
      this.clean(account)
    }
    setTimeout(again, Math.min(Math.max(ms, 1_000), 60 * RETRY_MS)).unref?.()
  }

  /** Null in an app that can do neither, as after an update; the next connection may. */
  private async takeAway(
    live: PluginChatConnection,
    at: ChatMessageAt
  ): Promise<ChatSendResult | null> {
    if (live.can.includes('remove')) {
      return live.remove(at)
    }
    return live.can.includes('edit') ? live.edit(at, { text: OVER }) : null
  }

  /** The account goes: one short try, as nobody can take them away later. */
  async leave(account: string): Promise<void> {
    const live = this.deps.outbox.connectionOf(account)
    const tries = live
      ? this.deps.state.workingPosts(account).map((post) => this.takeAway(live, post.statusRef))
      : []
    await withTimeout(Promise.all(tries), LEAVE_MS, [])
  }

  forget(account: string): void {
    for (const [conversation, post] of this.posts) {
      if (post.account === account) {
        this.posts.delete(conversation)
      }
    }
  }
}
