// Buttoned prompt cards of desktop connectors (Feishu/Lark, Telegram): one card per prompt, closed
// when the prompt is answered in Orca, superseded, or its turn ends. The card is recorded before it
// is posted, so one whose prompt settles mid-post is closed as soon as the post returns.
import type { ConnectorPrompt } from '../../shared/connectors/connector-cloud-contract'
import { isAsyncQuestionPrompt } from './external-conversation-chat-prompts'
import type { ConversationEvent } from './external-conversation-events'

export type PromptCardRetirement =
  | { kind: 'answered'; answeredWith?: string }
  | { kind: 'answered_here' }
  | { kind: 'closed' }

export type PostedCard<C> = C & { activate?: () => Promise<unknown> }

export type PromptCardOps<C> = {
  /** Null when shown as a note that never closes; rejects when nothing was shown. */
  post: (prompt: ConnectorPrompt, acceptsReply: boolean) => Promise<PostedCard<C> | null>
  retire: (cards: readonly C[], why: PromptCardRetirement) => Promise<void>
  /** Called once `post` returned a live button card (not retired mid-post). */
  onShown?: (promptId: string) => void
}

type Slot<C> = {
  externalId: string
  promptId: string
  acceptsReply: boolean
  survivesTurnEnd: boolean
  /** Null while posting, or when the post left no card to close (a note, a text fallback). */
  card: PostedCard<C> | null
  retired: PromptCardRetirement | null
}

const MAX_SETTLED_CARDS = 500

export class ConnectorPromptCards<C> {
  private readonly slots = new Map<string, Slot<C>>()
  private readonly latestTurnAt = new Map<string, number>()
  private readonly settled = new Set<string>()

  constructor(private readonly cardKey: (card: C) => string) {}

  isSettled(key: string): boolean {
    return this.settled.has(key)
  }

  markSettled(key: string): void {
    this.settled.delete(key)
    this.settled.add(key)
    if (this.settled.size > MAX_SETTLED_CARDS) {
      this.settled.delete(this.settled.values().next().value!)
    }
  }

  /** Applies a seam event to the cards; true when the event needs no further handling. */
  async handle(event: ConversationEvent, ops: PromptCardOps<C>): Promise<boolean> {
    const { externalId } = event.conversation
    if (event.kind === 'turn-started') {
      const prev = this.latestTurnAt.get(externalId)
      if (prev === undefined || event.at > prev) {
        this.latestTurnAt.set(externalId, event.at)
      }
      return true
    }
    if (event.kind === 'turn-ended') {
      // A late end for an older turn must not close the newer turn's live prompt.
      const latest = this.latestTurnAt.get(externalId)
      if (latest === undefined || (event.turnId !== null && event.turnId >= latest)) {
        await this.retire(externalId, (slot) => !slot.survivesTurnEnd, { kind: 'closed' }, ops)
      }
      return false
    }
    if (event.kind === 'unlinked') {
      await this.retire(externalId, () => true, { kind: 'closed' }, ops)
      return false
    }
    if (event.kind !== 'prompt') {
      return false
    }
    const { promptId } = event.prompt
    if (event.answered || event.closed) {
      const why: PromptCardRetirement = event.closed
        ? event.answeredHere
          ? { kind: 'answered_here' }
          : { kind: 'closed' }
        : { kind: 'answered', answeredWith: event.answeredWith }
      await this.retire(externalId, (slot) => slot.promptId === promptId, why, ops)
      return true
    }
    const key = `${externalId}\n${promptId}`
    const existing = this.slots.get(key)
    if (existing) {
      await this.activate(existing, ops)
      return true
    }
    const slot: Slot<C> = {
      externalId,
      promptId,
      acceptsReply:
        event.prompt.kind === 'question' &&
        !!event.prompt.byReply &&
        !isAsyncQuestionPrompt(event.prompt),
      survivesTurnEnd: isAsyncQuestionPrompt(event.prompt),
      card: null,
      retired: null
    }
    this.slots.set(key, slot)
    await this.retire(externalId, (entry) => entry.promptId !== promptId, { kind: 'closed' }, ops)
    let card: PostedCard<C> | null
    try {
      card = slot.retired ? null : await ops.post(event.prompt, slot.acceptsReply)
    } catch (error) {
      // No active card was published. A repeat of the event may try again.
      if (this.slots.get(key) === slot) {
        this.slots.delete(key)
      }
      throw error
    }
    slot.card = card
    if (card && slot.retired) {
      this.markSettled(this.cardKey(card))
      await ops.retire([card], slot.retired)
    } else if (card?.activate) {
      await this.activate(slot, ops)
    } else if (card && event.prompt.kind !== 'unsupported') {
      ops.onShown?.(promptId)
    }
    return true
  }

  private async activate(slot: Slot<C>, ops: PromptCardOps<C>): Promise<void> {
    const card = slot.card
    if (!card?.activate) {
      return
    }
    // Keep replies routable while editing, but let only one replay try this message at a time.
    const edit = card.activate
    delete card.activate
    for (let attempt = 0; attempt < 2 && !slot.retired; attempt++) {
      try {
        await edit()
        break
      } catch {
        if (attempt === 1) {
          card.activate = edit
        }
      }
    }
    if (slot.retired) {
      // The question edit may have landed after the closing edit.
      await ops.retire([card], slot.retired)
    } else if (!card.activate) {
      ops.onShown?.(slot.promptId)
    }
  }

  /** The open card a button tap belongs to. */
  find(key: string): C | undefined {
    return this.findWhere((card) => this.cardKey(card) === key)
  }

  findReply(matches: (card: C) => boolean): C | undefined {
    return this.findWhere((card, slot) => slot.acceptsReply && matches(card))
  }

  private findWhere(matches: (card: C, slot: Slot<C>) => boolean): C | undefined {
    for (const slot of this.slots.values()) {
      if (slot.card && matches(slot.card, slot)) {
        return slot.card
      }
    }
    return undefined
  }

  /** Forgets a card that was answered from it or refused as stale; false when it was already gone. */
  drop(card: C, why: PromptCardRetirement | false = { kind: 'closed' }): boolean {
    const key = this.cardKey(card)
    for (const [slotKey, slot] of this.slots) {
      if (slot.card && this.cardKey(slot.card) === key) {
        this.slots.delete(slotKey)
        slot.retired = why || { kind: 'closed' }
        if (why) {
          this.markSettled(key)
        }
        return true
      }
    }
    return false
  }

  /** Forgets every conversation whose externalId starts with the prefix (all when omitted). */
  clear(externalIdPrefix = ''): void {
    for (const [key, slot] of this.slots) {
      if (slot.externalId.startsWith(externalIdPrefix)) {
        this.slots.delete(key)
        slot.retired = { kind: 'closed' }
      }
    }
    for (const externalId of this.latestTurnAt.keys()) {
      if (externalId.startsWith(externalIdPrefix)) {
        this.latestTurnAt.delete(externalId)
      }
    }
  }

  private async retire(
    externalId: string,
    match: (slot: Slot<C>) => boolean,
    why: PromptCardRetirement,
    ops: PromptCardOps<C>
  ): Promise<void> {
    const cards: C[] = []
    for (const [key, slot] of this.slots) {
      if (slot.externalId === externalId && match(slot)) {
        this.slots.delete(key)
        slot.retired = why
        if (slot.card) {
          cards.push(slot.card)
        }
      }
    }
    if (cards.length > 0) {
      cards.forEach((card) => this.markSettled(this.cardKey(card)))
      await ops.retire(cards, why)
    }
  }
}
