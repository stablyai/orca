// Finds each Feishu/Lark turn's card by the requests the turn answers, one event of a conversation at a time.
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import type { JournalConnectorReplyRow } from '../../shared/agent-session/journal/journal-connector-reply'
import type { ConversationEvent } from '../external-conversations/external-conversation-events'
import { resolveLarkDeliveryTarget } from './lark-bridge-delivery'
import {
  LARK_QUIET_MS,
  LarkBackgroundWork,
  isLarkStreamConversation,
  isSilentLarkTurn,
  LarkQuietRequests
} from './lark-group-stream'
import { larkReplyAccount, parseLarkConversationExternalId } from './lark-message-text'
import { noteLarkTurn } from './lark-own-answers'
import type { LarkRestClient } from './lark-rest-client'
import type { LarkStateStore } from './lark-state-store'
import { releaseLarkTurn, type LarkTurnSlot, type LarkTurnUi } from './lark-status-cards'
import { runSerializedByKey } from './lark-topic-turn'
import { recordLarkTurnActivity } from './lark-turn-progress'
import { keptCardOf } from './lark-unsent-cards'

type EndedEvent = Extract<ConversationEvent, { kind: 'turn-ended' }>
type StepEvent = Extract<ConversationEvent, { kind: 'activity' }>
type PromptEvent = Extract<ConversationEvent, { kind: 'prompt' }>
export type LarkRun = { externalId: string; live: boolean; opening?: boolean }

const END_WAIT_MS = 2_000

const appOf = (externalId: string) => parseLarkConversationExternalId(externalId)?.appId ?? ''

const idsOf = (rows: readonly JournalConnectorReplyRow[]): string[] =>
  rows.map((row) => row.deliveryId)

export class LarkConversationTurns {
  private readonly queues = new Map<string, Promise<void>>()
  private readonly runs = new Set<LarkRun>()
  // Each conversation's running turn, by the last date it was told under.
  private readonly running = new Map<string, number>()
  readonly work = new LarkBackgroundWork()
  // Conversations whose chat is being handed a request.
  private readonly starting = new Set<{ externalId: string; id: string }>()
  readonly quiet: LarkQuietRequests

  constructor(
    private readonly deps: {
      turnUi: LarkTurnUi
      stateStore: LarkStateStore
      getClient: (appId: string) => LarkRestClient | null
      getBotNameForApp: (appId: string) => string
      replyJournal?: () => ConnectorReplyJournal | null
      drain: (appId: string) => void
      quietMs?: number
    }
  ) {
    this.quiet = new LarkQuietRequests(
      deps.quietMs ?? LARK_QUIET_MS,
      this.inStream,
      (externalId, id) => {
        void this.run(externalId, (run) => this.showLate(run, id)).catch((error: unknown) =>
          console.warn('[lark-bridge] could not show a long request', error)
        )
      }
    )
  }

  private readonly inStream = (externalId: string): boolean =>
    isLarkStreamConversation(this.deps.stateStore, externalId)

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

  clear(appId?: string): void {
    for (const run of this.runs) {
      run.live &&= appId !== undefined && !run.externalId.startsWith(`${appId}:`)
    }
    this.quiet.clear(appId)
    this.work.clear(appId)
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
    if (!slot && this.inStream(run.externalId)) {
      return undefined
    }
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

  /** A request in the stream took long: its card with Stop comes, unless it was answered meanwhile. */
  private async showLate(run: LarkRun, id: string): Promise<void> {
    // Before the read: an answer saved after it waits for the card.
    run.opening = true
    const open = idsOf(await this.unanswered(run.externalId, { unfilledOnly: true }))
    if (!open.includes(id) || this.slotOf(run, [id])) {
      return
    }
    const live = this.joinable(run.externalId)
    await (live
      ? this.standFor(live, [id])
      : this.openCard(run, [id], this.running.get(run.externalId)))
  }

  whileStarting<T>(externalId: string, id: string, delivering: Promise<T>): Promise<T> {
    const one = { externalId, id }
    this.starting.add(one)
    return delivering.finally(() => this.starting.delete(one))
  }

  /** Whether the conversation has an open request, or `request` is one. */
  async hasOpen(externalId: string, request?: string): Promise<boolean> {
    const open = idsOf(await this.unanswered(externalId, { unfilledOnly: true }))
    const starting = [...this.starting].filter((one) => one.externalId === externalId)
    const ids = [...open, ...starting.map(({ id }) => id)]
    return request === undefined ? ids.length > 0 : ids.includes(request)
  }

  /** Follows a conversation's turn, open question and background work. */
  note(run: LarkRun, event: ConversationEvent): void {
    this.quiet.note(event)
    if (event.kind === 'turn-started' && !event.adopted) {
      const requests = event.answers ?? (event.deliveryId ? [event.deliveryId] : [])
      this.started(run, event.at, requests)
      noteLarkTurn(run.externalId, event.at, requests)
    } else if (event.kind === 'workers') {
      this.work.note(event)
    }
  }

  /** A silent turn is saved just before its end is told; an end that never comes holds it only briefly. */
  readonly awaitsEnd = (row: JournalConnectorReplyRow): boolean => {
    const { externalId } = row.conversation
    const turn = this.running.get(externalId)
    const waits = turn !== undefined && this.inStream(externalId) && isSilentLarkTurn(row, turn)
    if (waits) {
      setTimeout(() => {
        void (this.running.get(externalId) === turn && this.running.delete(externalId))
        this.deps.drain(appOf(externalId))
      }, END_WAIT_MS).unref?.()
    }
    return waits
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
    const target = resolveLarkDeliveryTarget(
      stateStore,
      getBotNameForApp,
      accountId,
      externalId,
      ids
    )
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
    this.quiet.arm(run.externalId, slot ? [] : ids)
  }

  unlinked({ externalId }: LarkRun, keep?: LarkTurnSlot): void {
    this.running.delete(externalId)
    const { turnUi } = this.deps
    const retired = turnUi.turns.get(externalId)?.filter((slot) => slot !== keep)
    retired?.forEach((slot) => turnUi.shiftTurn(externalId, slot))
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
