// Owns which card each turn of a Feishu/Lark conversation has, one event of a conversation at a time.
import { createHash } from 'node:crypto'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import type { JournalConnectorReplyRow } from '../../shared/agent-session/journal/journal-connector-reply'
import type {
  ConversationEvent,
  ConversationSnapshot
} from '../external-conversations/external-conversation-events'
import { clearTrailingPatchTimer } from './lark-activity-patch'
import { resolveLarkDeliveryTarget } from './lark-bridge-delivery'
import { parseLarkConversationExternalId } from './lark-message-text'
import { noteLarkTurn } from './lark-own-answers'
import type { LarkStateStore } from './lark-state-store'
import type { LarkTurnSlot, LarkTurnUi } from './lark-status-cards'
import { runSerializedByKey } from './lark-topic-turn'
import { recordLarkTurnActivity } from './lark-turn-progress'

type ActivityEvent = Extract<ConversationEvent, { kind: 'activity' }>
type EndedEvent = Extract<ConversationEvent, { kind: 'turn-ended' }>
type Turn = {
  turnId: number
  deliveryId?: string
  /** The messages known to be in it, shared with `noteLarkTurn`. */
  requests: string[]
  /** Its start wasn't heard (a restart): a card may already be out. */
  resumed?: true
  ended?: true
}

export class LarkConversationTurns {
  private readonly queues = new Map<string, Promise<void>>()
  private readonly newest = new Map<string, Turn>()

  constructor(
    private readonly deps: {
      turnUi: LarkTurnUi
      stateStore: LarkStateStore
      getBotNameForApp: (appId: string) => string
      replyJournal?: () => ConnectorReplyJournal | null
    }
  ) {}

  /** Never await the reply outbox inside `work`: it claims cards through this same queue. */
  run = <T>(externalId: string, work: () => Promise<T>): Promise<T> =>
    runSerializedByKey(this.queues, externalId, work)

  clear(appId?: string): void {
    for (const externalId of this.newest.keys()) {
      if (!appId || externalId.startsWith(`${appId}:`)) {
        this.newest.delete(externalId)
      }
    }
  }

  /** A watch begun mid-turn is told of no start, only of the turn its snapshot shows. */
  saw(snapshot: ConversationSnapshot): void {
    for (const { conversation, turnId, trace } of snapshot.conversations) {
      const { source, externalId } = conversation
      const known = this.newest.get(externalId)?.turnId === turnId
      if (source === 'lark' && turnId !== null && !known && trace?.heard !== 'none') {
        this.newest.set(externalId, { turnId, requests: [], resumed: true })
      }
    }
  }

  started(event: Extract<ConversationEvent, { kind: 'turn-started' }>): void {
    const { externalId } = event.conversation
    const { at: turnId, deliveryId } = event
    const slot = this.bind(externalId, turnId, deliveryId)
    if (event.adopted) {
      this.newest.delete(externalId)
      return
    }
    const requests = slot?.deliveryIds ?? (deliveryId ? [deliveryId] : [])
    const before = this.newest.get(externalId)
    const resumed = before?.ended ? undefined : before?.resumed
    this.newest.set(externalId, { turnId, deliveryId, requests, resumed })
    noteLarkTurn(externalId, event, [{ deliveryIds: requests }])
  }

  /** The turn's own card, else one opened for a message no turn has taken yet, else the card still
   *  open: a message joining a turn can date that turn anew, and an ended turn's answer closes its own. */
  private bind(externalId: string, turnId?: number, deliveryId = ''): LarkTurnSlot | undefined {
    const slots = this.deps.turnUi.turns.get(externalId) ?? []
    if (turnId === undefined) {
      return slots.at(-1)
    }
    const slot =
      slots.find((s) => s.turnId === turnId) ??
      slots.find((s) => s.deliveryIds.includes(deliveryId)) ??
      slots.find((s) => s.turnId === undefined) ??
      slots[0]
    if (slot && slot.turnId !== turnId) {
      slot.meta.movedOn = slot.turnId !== undefined
      slot.turnId = turnId
    }
    return slot
  }

  /** A turn's step: its card, posted now if the turn had none. */
  async step(event: ActivityEvent): Promise<LarkTurnSlot | undefined> {
    const { externalId } = event.conversation
    if (event.turnId !== undefined && this.newest.get(externalId)?.turnId !== event.turnId) {
      this.newest.set(externalId, { turnId: event.turnId, requests: [], resumed: true })
    }
    return this.show(externalId, this.bind(externalId, event.turnId), event)
  }

  /** A question names no turn: it is the running one's. */
  async asked(externalId: string): Promise<void> {
    const turn = this.newest.get(externalId)
    if (turn && !turn.ended) {
      await this.show(externalId, this.bind(externalId, turn.turnId))
    }
  }

  private async show(
    externalId: string,
    slot: LarkTurnSlot | undefined,
    event?: ActivityEvent
  ): Promise<LarkTurnSlot | undefined> {
    if (slot) {
      if (event) {
        recordLarkTurnActivity(slot.meta, event)
      }
      await this.postAgain(slot)
      return slot
    }
    const turn = this.newest.get(externalId)
    const { stateStore, getBotNameForApp, turnUi } = this.deps
    const appId = parseLarkConversationExternalId(externalId)?.appId
    const target =
      turn && appId && resolveLarkDeliveryTarget(stateStore, getBotNameForApp, appId, externalId)
    if (!turn || !target || !target.isGroup) {
      return undefined
    }
    const { appId: accountId } = target
    // Out from before a restart, a card may be this turn's: which one it was isn't known any more.
    const open = stateStore
      .listPendingStatusCards(accountId, externalId)
      .some((card) => !card.patchedAnswerDeliveryId)
    if (turn.resumed && open) {
      return undefined
    }
    const waiting = (await this.waiting(externalId)).map((row) => row.deliveryId)
    const deliveryId = waiting.find((id) => id === turn.deliveryId) ?? waiting[0]
    if (!deliveryId) {
      return undefined
    }
    // The same for every attempt, after a restart too, so Lark shows the card once.
    const requestId = `turn:${createHash('sha256').update(`${externalId}\0${turn.turnId}`).digest('hex').slice(0, 32)}`
    const meta: LarkTurnSlot['meta'] = {
      ...target,
      inboundMessageId: deliveryId,
      requestId,
      lost: turn.resumed,
      unasked: new Set([deliveryId])
    }
    if (event) {
      recordLarkTurnActivity(meta, event)
    }
    const { turnId } = turn
    return turnUi.open({ accountId, externalId, deliveryId, meta, turnId })
  }

  private async postAgain(slot: LarkTurnSlot): Promise<void> {
    if (slot.meta.requestId && slot.statusRef === undefined) {
      await this.deps.turnUi.post(slot)
    }
  }

  /** Requests of the conversation still unanswered that no card stands for. */
  async waiting(externalId: string): Promise<JournalConnectorReplyRow[]> {
    const appId = parseLarkConversationExternalId(externalId)?.appId ?? ''
    const shown = this.deps.stateStore
      .listPendingStatusCards(appId, externalId)
      .flatMap((card) => card.deliveryIds)
    const rows = await this.deps
      .replyJournal?.()
      ?.read()
      .catch(() => [])
    return (rows ?? []).filter(
      ({ conversation, deliveryId, fill }) =>
        conversation.source === 'lark' &&
        conversation.externalId === externalId &&
        !fill &&
        !shown.includes(deliveryId)
    )
  }

  /** The live card a new @mention joins once the chat takes it. */
  joinable(externalId: string): LarkTurnSlot | undefined {
    const { turnUi } = this.deps
    return (
      turnUi.activeSlot(externalId) ??
      turnUi.turns.get(externalId)?.find((s) => s.meta.requestId && s.statusRef === undefined)
    )
  }

  /** Opens a mention's card; it stands for the messages before it too, whose turn may take it. */
  async open(externalId: string, post: () => Promise<LarkTurnSlot>): Promise<LarkTurnSlot> {
    const before = (await this.waiting(externalId)).map((row) => row.deliveryId)
    const slot = await post()
    if (before.length > 0) {
      slot.deliveryIds.unshift(...before)
      slot.meta.unasked = new Set(before)
    }
    return slot
  }

  /** The chat took a message; false when no live card is left for a mention to join. */
  async took(externalId: string, id: string, mentioned: boolean, open?: LarkTurnSlot) {
    const slots = this.deps.turnUi.turns.get(externalId) ?? []
    const slot = slots.find((s) => s.deliveryIds.includes(id)) ?? (open?.active ? open : undefined)
    if (mentioned && slot) {
      slot.meta.unasked?.delete(id)
      if (!slot.deliveryIds.includes(id)) {
        slot.deliveryIds.push(id)
      }
      await this.postAgain(slot)
      await this.deps.turnUi.persist(slot)
    }
    const turn = this.newest.get(externalId)
    if (turn && !turn.ended && !turn.requests.includes(id)) {
      const owner = slots.find((s) => s.deliveryIds === turn.requests)
      if (owner && !mentioned) {
        owner.meta.unasked = new Set([...(owner.meta.unasked ?? []), id])
      }
      turn.requests.push(id)
    }
    return Boolean(slot && (slot.statusRef !== undefined || slot.meta.requestId))
  }

  /** The ended turn's card. One that ends late, after another began, has none of the later one's. */
  ending({ conversation, turnId }: EndedEvent): LarkTurnSlot | undefined {
    const { externalId } = conversation
    const slots = this.deps.turnUi.turns.get(externalId) ?? []
    const newest = this.newest.get(externalId)
    const told = newest && turnId !== null && turnId !== undefined && turnId <= newest.turnId
    return (
      slots.find((s) => s.turnId !== undefined && s.turnId === turnId) ??
      (told || slots[0]?.turnId !== undefined ? undefined : slots[0])
    )
  }

  /** The requests of a turn that ended with no card, once. */
  ended({ conversation, turnId }: EndedEvent): readonly string[] {
    const turn = this.newest.get(conversation.externalId)
    if (!turn || turn.ended || turn.turnId !== turnId) {
      return []
    }
    turn.ended = true
    return turn.requests
  }

  unlinked(externalId: string): LarkTurnSlot[] {
    this.newest.delete(externalId)
    const slots = [...(this.deps.turnUi.turns.get(externalId) ?? [])]
    slots.forEach((slot) => clearTrailingPatchTimer(slot.meta))
    return slots.filter((slot) => slot.meta.requestId)
  }
}
