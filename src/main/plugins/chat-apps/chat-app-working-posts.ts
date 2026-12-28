import { runKeyedSerializedOperation } from '#shared/concurrency/keyed-serialized-operations'
import type { ChatMessageAt } from '#shared/plugins/workers/plugin-chat-protocol'
import type { ConversationEvent } from '../../external-conversations/external-conversation-events'
import type { DiscardableReplyJournal } from '../../local-connectors/disconnect-replies'
import { turnStatusText } from '../../local-connectors/plan-steps'
import { LocalTurnUi } from '../../local-connectors/turn-ui'
import type { ChatAppOutbox } from './chat-app-outbox'
import { cutPosts, escapePostText } from './chat-app-post-text'
import type { ChatAppStateStore } from './chat-app-state-store'

/** `isTaken`: the chat has the question, so the end of a turn may close its post. */
type Meta = { question: string; isTaken?: true; shown?: string; quietUntil?: number }

/** What a post says that the app cannot take away. */
const OVER = 'Done.'

/** The "Working on it…" post of each question. The answer is a post of its own, as a changed one
 *  rings nobody. */
export class ChatAppWorkingPosts {
  private readonly turns: LocalTurnUi<Meta, ChatMessageAt>
  /** One step at a time in each conversation: an answer can be there before the post is. */
  private readonly steps = new Map<string, Promise<void>>()

  constructor(
    private readonly deps: {
      state: ChatAppStateStore
      outbox: ChatAppOutbox
      journal: () => Promise<DiscardableReplyJournal | null>
      now?: () => number
    }
  ) {
    const { state, outbox, now = Date.now } = deps
    const connection = (account: string) => outbox.connectionOf(account)
    this.turns = new LocalTurnUi<Meta, ChatMessageAt>({
      now,
      // Activity already comes 3 seconds apart.
      activityThrottleMs: 2_500,
      statusKey: (_account, { chat, message }) => JSON.stringify([chat, message]),
      postStatus: ({ accountId, externalId, meta }) =>
        outbox.working(accountId, externalId, turnStatusText({}), meta.question),
      updateStatus: async ({ accountId, statusRef, meta }, words) => {
        const live = connection(accountId)
        const text = live && cutPosts(escapePostText(words), live.limits.text)[0]
        if (text && statusRef && text !== meta.shown && now() >= (meta.quietUntil ?? 0)) {
          const said = await live.edit(statusRef, { text })
          meta.shown = said.kind === 'done' ? text : undefined
          meta.quietUntil = now() + (said.kind === 'later' ? (said.afterMs ?? 0) : 0)
        }
      },
      removeStatus: async (account, at) => {
        const live = connection(account)
        const said = await (live?.can.includes('remove')
          ? live.remove(at)
          : live?.edit(at, { text: OVER }))
        // Else it is tried again when the account next connects or answers.
        if (said?.kind === 'done' || said?.kind === 'never') {
          state.setWorking(account, at, null)
        }
      },
      persistStatus: ({ accountId, deliveryIds }, at) =>
        state.setWorking(accountId, at, [...deliveryIds]),
      listPersistedStatuses: (account) => state.workingPosts(account)
    })
  }

  /** Before the chat gets the question. Resolves to what tells whether the chat took it. */
  begin(
    account: string,
    externalId: string,
    deliveryId: string,
    question: string
  ): (isTaken: boolean) => void {
    if (!this.deps.outbox.connectionOf(account)?.can.includes('edit')) {
      return () => undefined
    }
    this.step(externalId, async () => {
      const running = this.turns.activeSlot(externalId)
      if (!running || !(await this.turns.joinSlot(running, deliveryId))) {
        const meta = { question }
        await this.turns.open({ accountId: account, externalId, deliveryId, meta })
      }
    })
    return (isTaken) =>
      this.step(externalId, async () => {
        const slot = this.turns.turns
          .get(externalId)
          ?.find(({ deliveryIds }) => deliveryIds.includes(deliveryId))
        if (slot && isTaken) {
          slot.meta.isTaken = true
        } else if (slot) {
          await this.turns.finishDeliveries(externalId, [deliveryId])
        }
      })
  }

  handle(event: ConversationEvent): void {
    const { externalId } = event.conversation
    if (!this.turns.turns.has(externalId) && !this.steps.has(externalId)) {
      return
    }
    if (event.kind === 'activity') {
      this.step(externalId, () => this.turns.handleActivity(externalId, turnStatusText(event)))
    } else if (event.kind === 'turn-ended') {
      this.step(externalId, () => this.settle(externalId))
    } else if (event.kind === 'unlinked') {
      this.step(externalId, async () => {
        while (await this.turns.finishSlot(externalId)) {
          // Each of them.
        }
      })
    }
  }

  answered(externalId: string, deliveryIds: readonly string[]): void {
    this.step(externalId, () => this.turns.finishDeliveries(externalId, deliveryIds))
  }

  /** Takes away what a restart or a lost connection left behind. */
  async sweep(account: string): Promise<void> {
    // What is being taken away right now is not left behind.
    await Promise.all(this.steps.values())
    const journal = await this.deps.journal()
    if (journal && this.deps.state.workingPosts(account).length > 0) {
      await this.turns.sweepOrphans(account, journal, `plugin:${account}`)
    }
  }

  forget(account?: string): void {
    this.turns.clearAccount(account)
  }

  /** A turn can end without an answer for the chat; then nothing is owed for its questions. */
  private async settle(externalId: string): Promise<void> {
    const taken = (this.turns.turns.get(externalId) ?? []).filter(({ meta }) => meta.isTaken)
    const journal = taken.length > 0 ? await this.deps.journal() : null
    if (journal) {
      const owed = new Set((await journal.read()).map(({ deliveryId }) => deliveryId))
      const over = taken.flatMap(({ deliveryIds }) => deliveryIds.filter((id) => !owed.has(id)))
      await this.turns.finishDeliveries(externalId, over)
    }
  }

  private step(externalId: string, run: () => Promise<unknown>): void {
    void runKeyedSerializedOperation(this.steps, externalId, run).catch((error: unknown) =>
      console.warn('[chat-apps] could not show that the assistant works', error)
    )
  }
}
