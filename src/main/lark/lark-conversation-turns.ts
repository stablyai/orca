// Finds each Feishu/Lark turn's card by the requests the turn answers, one event of a conversation at a time.
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import type { JournalConnectorReplyRow } from '../../shared/agent-session/journal/journal-connector-reply'
import type { ConversationEvent } from '../external-conversations/external-conversation-events'
import { resolveLarkDeliveryTarget } from './lark-bridge-delivery'
import { larkReplyAccount, parseLarkConversationExternalId } from './lark-message-text'
import type { LarkRestClient } from './lark-rest-client'
import type { LarkRoutedMessage } from './lark-router-types'
import type { LarkStateStore } from './lark-state-store'
import {
  openLarkMessageTurn,
  releaseLarkTurn,
  type LarkTurnSlot,
  type LarkTurnUi
} from './lark-status-cards'
import { runSerializedByKey } from './lark-topic-turn'
import { recordLarkTurnActivity } from './lark-turn-progress'
import { keptCardOf } from './lark-unsent-cards'

type EndedEvent = Extract<ConversationEvent, { kind: 'turn-ended' }>
type StepEvent = Extract<ConversationEvent, { kind: 'activity' }>
type PromptEvent = Extract<ConversationEvent, { kind: 'prompt' }>
export type LarkRun = { externalId: string; live: boolean; opening?: boolean }

const appOf = (externalId: string) => parseLarkConversationExternalId(externalId)?.appId ?? ''

const idsOf = (rows: readonly JournalConnectorReplyRow[]): string[] =>
  rows.map((row) => row.deliveryId)

export class LarkConversationTurns {
  private readonly queues = new Map<string, Promise<void>>()
  private readonly runs = new Set<LarkRun>()
  // Each conversation's running turn, by the last date it was told under.
  private readonly running = new Map<string, number>()

  constructor(
    private readonly deps: {
      turnUi: LarkTurnUi
      stateStore: LarkStateStore
      getClient: (appId: string) => LarkRestClient | null
      getBotNameForApp: (appId: string) => string
      replyJournal?: () => ConnectorReplyJournal | null
      drain: (appId: string) => void
    }
  ) {}

  /** Runs `work` after the conversation's earlier work, unless its account signs out first. */
  async run<T>(externalId: string, work: (run: LarkRun) => Promise<T>): Promise<T | undefined> {
    const run: LarkRun = { externalId, live: true }
    this.runs.add(run)
    try {
      return await runSerializedByKey(this.queues, externalId, async () =>
        run.live ? work(run) : undefined
      )
    } finally {
      this.runs.delete(run)
      void (run.opening && this.deps.drain(appOf(externalId)))
    }
  }

  /** Whether a card of the conversation is on its way, so its answer waits for the drain after. */
  readonly busy = (externalId: string): boolean =>
    [...this.runs].some((run) => run.opening && run.externalId === externalId)

  /** Joins an open turn or opens a status card with the live installation client once queued. */
  openOrJoin(
    externalId: string,
    liveClient: () => LarkRestClient | null,
    routed: LarkRoutedMessage,
    statusMessageId?: string,
    replyToMessageId?: string
  ): Promise<LarkTurnSlot | undefined> {
    return this.run(externalId, async () => {
      const client = liveClient()
      return !client
        ? undefined
        : ((statusMessageId ? undefined : this.joinable(externalId)) ??
            openLarkMessageTurn(
              this.deps.turnUi,
              this.deps.stateStore,
              client,
              routed,
              externalId,
              statusMessageId,
              replyToMessageId
            ))
    })
  }

  clear(appId?: string): void {
    for (const run of this.runs) {
      run.live &&= appId !== undefined && !run.externalId.startsWith(`${appId}:`)
    }
    for (const externalId of this.running.keys()) {
      void ((!appId || externalId.startsWith(`${appId}:`)) && this.running.delete(externalId))
    }
  }

  private slotOf({ externalId }: LarkRun, ids: readonly string[]): LarkTurnSlot | undefined {
    const slots = this.deps.turnUi.turns.get(externalId)
    return slots?.find((slot) => slot.deliveryIds.some((id) => ids.includes(id)))
  }

  /** The running turn's card, opened now if it has none. Another turn's news does nothing. */
  async show(run: LarkRun, event: StepEvent | PromptEvent): Promise<LarkTurnSlot | undefined> {
    const { answers } = event
    const step = event.kind === 'activity' ? event : undefined
    const running = this.running.get(run.externalId)
    if (running === undefined || !answers || (step && step.turnId !== running)) {
      return undefined
    }
    let slot = this.slotOf(run, answers)
    let ids: string[] = []
    run.opening = !slot?.statusRef
    if (!slot) {
      const open = await this.unanswered(run.externalId, { unfilledOnly: true })
      const named = open.filter((row) => answers.includes(row.deliveryId))
      // None left of those named (typed in Orca, or sent into a turn that ended without them): the
      // turn answers the messages the chat has taken.
      ids = idsOf(named.length > 0 ? named : open.filter((row) => !row.queued))
      // One turn runs at a time: the card of a mention still waiting shows this one too.
      slot = ids[0] ? this.joinable(run.externalId) : undefined
    }
    if (!slot) {
      return this.openCard(run, ids, running, step)
    }
    slot.turnId = running
    await this.standFor(slot, ids)
    await this.postAgain(slot, step)
    return slot
  }

  /** Opens these requests' card: the one on record from before a restart, else a new one. */
  private async openCard(
    run: LarkRun,
    ids: readonly string[],
    turnId?: number,
    step?: StepEvent
  ): Promise<LarkTurnSlot | undefined> {
    const { turnUi, stateStore, getClient, getBotNameForApp } = this.deps
    const { externalId } = run
    const accountId = appOf(externalId)
    const target = resolveLarkDeliveryTarget(stateStore, getBotNameForApp, accountId, externalId)
    const [deliveryId, ...joined] = ids
    if (!run.live || !deliveryId || !target || !getClient(accountId)) {
      return undefined
    }
    const meta: LarkTurnSlot['meta'] = { ...target, inboundMessageId: deliveryId }
    void (step && recordLarkTurnActivity(meta, step))
    const opened = await turnUi.open({ accountId, externalId, deliveryId, meta, turnId })
    return this.standFor(opened, joined)
  }

  /** A new watch follows the cards still out from the one before, so their progress and Stop go on. */
  async resume(run: LarkRun, turnId: number | null, answers: readonly string[] = []) {
    const { externalId } = run
    const appId = appOf(externalId)
    const cards = this.deps.stateStore.listPendingStatusCards(appId, externalId)
    run.opening = cards.length > 0
    const left = cards.filter((c) => !c.patchedAnswerDeliveryId && !this.slotOf(run, c.deliveryIds))
    const account = larkReplyAccount(appId)
    const keys = left.flatMap((c) => c.deliveryIds.map((deliveryId) => ({ account, deliveryId })))
    const open = keys.length > 0 ? idsOf(await this.unanswered(externalId, { keys })) : []
    for (const { deliveryIds: ids } of left) {
      if (ids.some((id) => open.includes(id)) && !this.slotOf(run, ids)) {
        await this.openCard(run, ids)
      }
    }
    void (turnId !== null && run.live && this.started(run, turnId, answers))
  }

  /** Repeats a card's post that got no answer. */
  private async postAgain(slot: LarkTurnSlot, step?: StepEvent): Promise<void> {
    const { accountId, externalId, deliveryIds } = slot
    if (!slot.statusRef && keptCardOf(this.deps.stateStore, accountId, externalId, deliveryIds)) {
      void (step && recordLarkTurnActivity(slot.meta, step))
      await this.deps.turnUi.post(slot)
    }
  }

  private async standFor(slot: LarkTurnSlot, ids: readonly string[]): Promise<LarkTurnSlot> {
    const added = ids.filter((id) => !slot.deliveryIds.includes(id))
    if (slot.active && added.length > 0) {
      slot.deliveryIds.push(...new Set(added))
      await this.deps.turnUi.persist(slot)
    }
    return slot
  }

  /** The conversation's requests that run or wait to; not one an automatic continue still owes. */
  private async unanswered(
    externalId: string,
    options: Parameters<ConnectorReplyJournal['read']>[1]
  ): Promise<JournalConnectorReplyRow[]> {
    const rows = await this.deps
      .replyJournal?.()
      ?.read(undefined, options)
      .catch(() => [])
    return (rows ?? []).filter(
      ({ conversation, fill, cut, claimMessageId }) =>
        conversation.source === 'lark' &&
        conversation.externalId === externalId &&
        !fill &&
        (!cut || claimMessageId !== undefined)
    )
  }

  /** The live card a new @mention joins once the chat takes it. */
  joinable(externalId: string): LarkTurnSlot | undefined {
    const { turnUi } = this.deps
    return turnUi.activeSlot(externalId) ?? turnUi.turns.get(externalId)?.at(-1)
  }

  /** The chat took a mention into the live card's turn or behind it; false when no card is left. */
  async joined(card: LarkTurnSlot, id: string): Promise<boolean> {
    const join = async (run: LarkRun) => {
      const slot = this.joinable(run.externalId)
      run.opening = slot !== undefined
      if (slot) {
        await this.standFor(slot, [id])
        await this.postAgain(slot)
      }
      return slot?.active === true
    }
    return (
      (await this.deps.turnUi.joinSlot(card, id)) ||
      (await this.run(card.externalId, join)) !== false
    )
  }

  /** The chat refused a mention: its card goes, unless a running turn shows on it by now. */
  async refused(slot: LarkTurnSlot, id: string): Promise<void> {
    const { turnUi } = this.deps
    await this.run(slot.externalId, async () =>
      turnUi.trimSlotDeliveries(slot, new Set([id]))
        ? turnUi.persist(slot)
        : releaseLarkTurn(turnUi, slot.externalId, slot, false)
    )
  }

  /** The chat took this slot's message into a running turn: merge only while the slot is still live. */
  async releaseInTurn(slot: LarkTurnSlot): Promise<void> {
    const { turnUi } = this.deps
    await this.run(slot.externalId, async () => {
      if (!turnUi.turns.get(slot.externalId)?.includes(slot)) {
        return
      }
      await releaseLarkTurn(turnUi, slot.externalId, slot, true)
    })
  }

  /** A turn's start, or its start told again under another date: the card of its requests follows. */
  started(run: LarkRun, turnId: number, ids: readonly string[]): void {
    this.running.set(run.externalId, turnId)
    const slot = this.slotOf(run, ids)
    void (slot && (slot.turnId = turnId))
  }

  unlinked({ externalId }: LarkRun): void {
    this.running.delete(externalId)
    const { turnUi } = this.deps
    ;[...(turnUi.turns.get(externalId) ?? [])].forEach((slot) => turnUi.shiftTurn(externalId, slot))
  }

  /** Takes the ended turn's requests off its card: the card itself when it stood for no other. */
  async ended(
    run: LarkRun,
    { turnId, answers = [] }: EndedEvent
  ): Promise<LarkTurnSlot | undefined> {
    const { turnUi } = this.deps
    if (this.running.get(run.externalId) === turnId) {
      this.running.delete(run.externalId)
    }
    const slot = this.slotOf(run, answers)
    if (!slot || !turnUi.trimSlotDeliveries(slot, new Set(answers))) {
      return slot && turnUi.shiftTurn(run.externalId, slot)
    }
    slot.turnId = slot.turnId === turnId ? undefined : slot.turnId
    await turnUi.persist(slot)
    return undefined
  }
}
