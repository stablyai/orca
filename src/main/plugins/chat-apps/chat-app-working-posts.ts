import { randomBytes } from 'node:crypto'
import { runKeyedSerializedOperation } from '#shared/concurrency/keyed-serialized-operations'
import { withTimeout } from '#shared/concurrency/promise-timeout-fallback'
import { parsePluginConversation, pluginIdPart } from '#shared/connectors/plugin-chat-accounts'
import type {
  ChatButton,
  ChatMessageAt,
  ChatPress,
  ChatPressed
} from '#shared/plugins/workers/plugin-chat-protocol'
import type { ConversationEvent } from '../../external-conversations/external-conversation-events'
import type { ExternalConversationHost } from '../../external-conversations/external-conversation-host'
import type { ExternalConversationSeam } from '../../external-conversations/external-conversation-seam'
import type { DiscardableReplyJournal } from '../../local-connectors/disconnect-replies'
import { turnStatusText } from '../../local-connectors/plan-steps'
import type { PluginChatConnection } from '../workers/parent-process/plugin-worker-chat-connections'
import { isPressedAt } from './chat-app-file-posts'
import type { ChatAppOutbox } from './chat-app-outbox'
import { cutPosts, escapePostText } from './chat-app-post-text'
import type { ChatAppShown, ChatAppStateStore } from './chat-app-state-store'

/** Activity already comes 3 seconds apart. */
const EDIT_GAP_MS = 2_500
const RETRY_MS = 60_000
const LEAVE_MS = 3_000
/** To take one of them away, on one connection. */
const MOST_TRIES = 5

const STOP = 'stop-'
export const isStop = ({ button }: ChatPress): boolean => button.startsWith(STOP)
export const NOT_STOPPED: ChatPressed = { note: "Couldn't stop it. Stop it in Orca." }
const stopButton = (): ChatButton => ({
  id: `${STOP}${randomBytes(6).toString('hex')}`,
  label: 'Stop',
  style: 'bad'
})
const NOTHING: ChatPressed = { note: 'No active turn to stop.' }

/** A "working" post. `at`: once the app has it. */
type Post = {
  account: string
  conversation: string
  deliveryIds: string[]
  at?: ChatMessageAt
  text?: string
  stop?: ChatButton
  /** Somebody pressed it before the work began, such as while files still come. */
  stopNext?: () => Promise<unknown>
  nextEditAt: number
}

/** What a chat shows while the assistant works: a sign on each question, and one "Working on it…"
 *  post in the conversation. The answer is a post of its own, as a changed one rings nobody. Which
 *  questions are still open, the shared outbox knows. */
export class ChatAppWorkingPosts {
  private readonly posts = new Map<string, Post>()
  /** The last turn of a conversation. Orca itself knows whether it still runs. */
  private readonly turns = new Map<string, number>()
  /** Questions on their way to the chat, so not in the outbox yet. */
  private readonly onTheWay = new Set<string>()
  /** The call under way about a post or a sign; the one that takes it away comes after it. */
  private readonly calls = new WeakMap<ChatMessageAt, Promise<unknown>>()
  private readonly cleaning = new Map<string, Promise<void>>()
  /** For the next try. `isLimit`: the app takes nothing away until then. */
  private readonly waits = new Map<
    string,
    { timer: ReturnType<typeof setTimeout>; isLimit: boolean }
  >()
  /** One entry for each that failed. */
  private readonly tries = new WeakMap<PluginChatConnection, ChatMessageAt[]>()

  constructor(
    private readonly deps: {
      state: ChatAppStateStore
      outbox: ChatAppOutbox
      journal: () => Promise<DiscardableReplyJournal | null>
    }
  ) {}

  /** Before the chat gets the question. Call the result once the chat has it, or never will. */
  begin(
    account: string,
    externalId: string,
    deliveryId: string,
    question: ChatMessageAt
  ): () => void {
    const live = this.deps.outbox.connectionOf(account)
    const hasPosts = live?.can.includes('edit') && live.can.includes('remove')
    const hasSigns = live?.can.includes('busy')
    if (!live || (!hasPosts && !hasSigns)) {
      return () => undefined
    }
    const way = `${account}\0${deliveryId}`
    this.onTheWay.add(way)
    if (hasSigns) {
      this.save(account, {
        statusRef: question,
        deliveryIds: [deliveryId],
        conversation: externalId,
        isSign: true
      })
      this.calls.set(question, live.busy(question, true))
    }
    const running = this.posts.get(externalId)
    if (running) {
      running.deliveryIds.push(deliveryId)
      this.savePost(running)
    } else if (hasPosts) {
      const nextEditAt = Date.now() + EDIT_GAP_MS
      const post: Post = {
        account,
        conversation: externalId,
        deliveryIds: [deliveryId],
        ...(live.limits.buttons ? { stop: stopButton() } : {}),
        nextEditAt
      }
      this.posts.set(externalId, post)
      void this.deps.outbox
        .working(
          account,
          externalId,
          turnStatusText({}),
          question.message,
          post.stop && [post.stop]
        )
        .then((at) => {
          post.at = at
          this.savePost(post)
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

  /** Somebody who may stop it pressed the button. */
  async stop(
    seam: ExternalConversationSeam,
    host: ExternalConversationHost,
    account: string,
    press: ChatPress
  ): Promise<ChatPressed> {
    const { id, at, button } = press
    const post = [...this.posts.values()].find(({ stop }) => stop?.id === button)
    const chat = parsePluginConversation(post?.conversation ?? '').chat
    if (!post || post.account !== account || !isPressedAt(post.at ?? { chat }, at)) {
      return NOTHING
    }
    const key = { source: 'plugin' as const, externalId: post.conversation }
    const turn = this.turns.get(post.conversation)
    // Without a turn it would stop whatever comes to run.
    if (turn !== undefined) {
      const delivery = [at.chat, at.message, 'stop', id, `${turn}`].map(pluginIdPart).join('/')
      const said = await seam.cancel(host, key, delivery, turn)
      if (said.outcome !== 'refused' || said.reason !== 'turn_not_running') {
        return said.outcome === 'accepted' ? { note: 'Stopping…' } : NOT_STOPPED
      }
    }
    const stop = () => this.stop(seam, host, account, press)
    if (this.turns.get(post.conversation) !== turn) {
      return stop()
    }
    if (!post.deliveryIds.some((delivery) => this.onTheWay.has(`${account}\0${delivery}`))) {
      return NOTHING
    }
    post.stopNext = stop
    return { note: 'It stops as soon as it starts.' }
  }

  private savePost({ account, conversation, at, deliveryIds }: Post): void {
    if (at) {
      this.save(account, { statusRef: at, deliveryIds: [...deliveryIds], conversation })
    }
  }

  private save(account: string, shown: ChatAppShown): void {
    this.deps.state.setShown(account, shown)
    // At once: after a crash only this tells where it is.
    void this.deps.state.saved().catch(() => undefined)
  }

  handle(event: ConversationEvent): void {
    const { externalId } = event.conversation
    const { account } = parsePluginConversation(externalId)
    const post = this.posts.get(externalId)
    if (event.kind === 'turn-started' || event.kind === 'activity') {
      const turn = event.kind === 'activity' ? event.turnId : event.at
      this.turns.set(externalId, Math.max(turn, this.turns.get(externalId) ?? 0))
    } else if (event.kind === 'unlinked') {
      this.turns.delete(externalId)
    }
    if (event.kind === 'turn-started' && post?.stopNext) {
      void post
        .stopNext()
        .catch((error: unknown) => console.warn('[chat-apps] could not stop the work', error))
      post.stopNext = undefined
    }
    const live = post && this.deps.outbox.connectionOf(account)
    if (live && event.kind === 'activity') {
      const [text] = cutPosts(escapePostText(turnStatusText(event)), live.limits.text)
      const { at } = post
      const mayEdit = live.can.includes('edit') && Date.now() >= post.nextEditAt
      if (at && mayEdit && !this.calls.has(at) && text && text !== post.text) {
        post.text = text
        post.nextEditAt = Date.now() + EDIT_GAP_MS
        const edit = live.edit(at, { text }).then((said) => {
          this.calls.delete(at)
          if (said.kind === 'later') {
            post.nextEditAt = Date.now() + (said.afterMs ?? EDIT_GAP_MS)
          } else if (said.kind === 'never') {
            post.nextEditAt = Infinity
          }
        })
        this.calls.set(at, edit)
      }
    } else if (event.kind === 'unlinked') {
      if (post) {
        post.deliveryIds = []
      }
      for (const shown of this.deps.state.shown(account)) {
        if (shown.conversation === externalId) {
          this.save(account, { ...shown, deliveryIds: [] })
        }
      }
      this.clean(account)
    } else if (event.kind === 'turn-ended') {
      this.clean(account)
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
    const entries = this.waits.get(account)?.isLimit ? [] : state.shown(account)
    const journal = entries.length > 0 ? await this.deps.journal() : null
    const asked = entries
      .flatMap(({ deliveryIds }) => deliveryIds)
      .filter((id) => !this.onTheWay.has(`${account}\0${id}`))
    const keys = asked.map((deliveryId) => ({ account: `plugin:${account}`, deliveryId }))
    const rows = await journal?.read(undefined, { keys })
    // What was not asked about, such as a question that came meanwhile, counts as open.
    const over = new Set(asked).difference(new Set(rows?.map(({ deliveryId }) => deliveryId)))
    for (const shown of entries) {
      const { statusRef: at, deliveryIds, isSign } = shown
      const live = outbox.connectionOf(account)
      if (!rows || !live || this.waits.get(account)?.isLimit) {
        return
      }
      const [conversation, post] = [...this.posts].find(([, { at: its }]) => its === at) ?? []
      const tries = this.tries.get(live) ?? []
      if (
        !live.can.includes(isSign ? 'busy' : 'remove') ||
        tries.filter((its) => its === at).length === MOST_TRIES ||
        (post?.deliveryIds ?? deliveryIds).some((id) => !over.has(id))
      ) {
        continue
      }
      // The next question gets a post of its own.
      this.posts.delete(conversation ?? '')
      await this.calls.get(at)
      const said = await (isSign ? live.busy(at, false) : live.remove(at))
      if (said.kind === 'done' || said.kind === 'never') {
        state.setShown(account, shown, true)
        continue
      }
      state.setShown(account, { ...shown, deliveryIds: [] })
      this.tries.set(live, [...tries, at])
      clearTimeout(this.waits.get(account)?.timer)
      const isLimit = said.kind === 'later'
      const ms = (isLimit && said.afterMs) || RETRY_MS
      const again = () => this.waits.delete(account) && this.clean(account)
      const timer = setTimeout(again, Math.min(Math.max(ms, 1_000), 60 * RETRY_MS))
      timer.unref?.()
      this.waits.set(account, { timer, isLimit })
    }
  }

  /** The account goes: one short try, as nobody can take them away later. */
  async leave(account: string): Promise<void> {
    const live = this.deps.outbox.connectionOf(account)
    const tries = this.deps.state.shown(account).map(async ({ statusRef: at, isSign }) => {
      await this.calls.get(at)
      if (live?.can.includes(isSign ? 'busy' : 'remove')) {
        await (isSign ? live.busy(at, false) : live.remove(at))
      }
    })
    await withTimeout(Promise.all(tries), LEAVE_MS, [])
  }

  forget(account: string): void {
    for (const conversation of this.turns.keys()) {
      if (parsePluginConversation(conversation).account === account) {
        this.turns.delete(conversation)
      }
    }
    clearTimeout(this.waits.get(account)?.timer)
    this.waits.delete(account)
    for (const [conversation, post] of this.posts) {
      if (post.account === account) {
        this.posts.delete(conversation)
      }
    }
  }
}
