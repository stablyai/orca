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

/** The choice and where it was made, apart as on a Lark card, so neither reads as part of the other. */
export const answerLine = (where: string, label?: string): string =>
  label ? `✓ ${label} · ${where}` : `✓ ${where}`

/** What a card says once nothing on it can be pressed any more. */
export function promptCardEnd(why: PromptCardRetirement): string {
  if (why.kind === 'closed') {
    return 'This prompt is no longer pending.'
  }
  return why.kind === 'answered'
    ? answerLine('Answered in Orca', why.answeredWith)
    : answerLine('Answered here')
}

/** How the button of an approval looks, by what pressing it does. */
export function approvalLook({ id, label }: { id: string; label: string }) {
  const key = `${id} ${label}`
  return /deny|reject|decline|cancel/i.test(key)
    ? ('bad' as const)
    : /approve|allow|yes|accept/i.test(key)
      ? ('good' as const)
      : undefined
}

/** What a card says once `person` pressed `label`. */
export const promptCardPressed = (label: string, person: string, isApproval: boolean): string =>
  `✓ ${isApproval ? label : `Selected: ${label}`} by ${person}`

export type PromptCardOps<C> = {
  /** Null when shown as a note that never closes; rejects when nothing was shown. `isOpen`: whether it
   *  still waits for an answer, for a post that takes long. */
  post: (prompt: ConnectorPrompt, isOpen: () => boolean) => Promise<C | null>
  retire: (cards: readonly C[], why: PromptCardRetirement) => Promise<void>
  /** Called once `post` returned a live button card (not retired mid-post). */
  onShown?: (promptId: string) => void
}

/** A prompt in words. `masked`: raised in Orca, so that a group reads neither its text nor its
 *  options. `how`: where a prompt without buttons is answered. */
export function connectorPromptText(
  prompt: ConnectorPrompt,
  isDirect: boolean
): { masked: boolean; text: string; how: string } {
  const masked = prompt.raisedBy === 'orca' && !isDirect
  const text = masked
    ? 'Needs attention in Orca.'
    : prompt.kind === 'approval'
      ? prompt.summary
        ? `${prompt.tool}\n\n${prompt.summary}`
        : `Approve ${prompt.tool}?`
      : prompt.kind === 'unsupported'
        ? (prompt.text ?? 'Needs attention in Orca.')
        : prompt.header
          ? `${prompt.header}\n\n${prompt.question}`
          : prompt.question
  // In a group a message that is no reply may never reach the assistant.
  const typed = isDirect ? 'Type your answer here.' : 'Reply to this message to answer.'
  const how =
    prompt.kind === 'unsupported' && prompt.byReply ? typed : 'Answer in Orca to continue.'
  return { masked, text, how }
}

/** Not an approval, nor what Orca itself asks: those are decided where one sees who decides. */
export const takesTypedChoice = (
  prompt: ConnectorPrompt
): prompt is Extract<ConnectorPrompt, { kind: 'question' }> =>
  prompt.kind === 'question' && prompt.raisedBy !== 'orca'

type Slot<C> = {
  externalId: string
  promptId: string
  takesWords: boolean
  survivesTurnEnd: boolean
  /** Null while posting, or when the post left no card to close (a note, a text fallback). */
  card: C | null
  retired: PromptCardRetirement | null
}

const MAX_SETTLED_CARDS = 500

export class ConnectorPromptCards<C> {
  private readonly slots = new Map<string, Slot<C>>()
  private readonly latestTurnAt = new Map<string, number>()
  private readonly settled = new Set<string>()

  constructor(
    private readonly cardKey: (card: C) => string,
    /** For an app without buttons: a question with choices is answered by typing one. */
    private readonly typesChoices = false
  ) {}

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
    if (this.slots.has(key)) {
      return true
    }
    const slot: Slot<C> = {
      externalId,
      promptId,
      takesWords:
        (event.prompt.kind === 'unsupported' && event.prompt.byReply === true) ||
        (this.typesChoices && takesTypedChoice(event.prompt)),
      survivesTurnEnd: isAsyncQuestionPrompt(event.prompt),
      card: null,
      retired: null
    }
    this.slots.set(key, slot)
    await this.retire(externalId, (entry) => entry.promptId !== promptId, { kind: 'closed' }, ops)
    let card: C | null
    try {
      card = slot.retired ? null : await ops.post(event.prompt, () => !slot.retired)
    } catch (error) {
      // Nothing was shown, so a repeat of the event posts again.
      if (this.slots.get(key) === slot) {
        this.slots.delete(key)
      }
      throw error
    }
    if (card && slot.retired) {
      this.markSettled(this.cardKey(card))
      await ops.retire([card], slot.retired)
    } else {
      slot.card = card
      if (card && event.prompt.kind !== 'unsupported') {
        ops.onShown?.(promptId)
      }
    }
    return true
  }

  /** The open card a button tap belongs to. */
  find(key: string): C | undefined {
    for (const slot of this.slots.values()) {
      if (slot.card && this.cardKey(slot.card) === key) {
        return slot.card
      }
    }
    return undefined
  }

  /** The open cards of every conversation whose externalId starts with the prefix. */
  under(externalIdPrefix: string): C[] {
    return [...this.slots.values()].flatMap(({ externalId, card }) =>
      card && externalId.startsWith(externalIdPrefix) ? [card] : []
    )
  }

  /** The question a conversation shows that a typed message answers. */
  awaitingWords(externalId: string): C | undefined {
    for (const slot of this.slots.values()) {
      if (slot.externalId === externalId && slot.takesWords && slot.card) {
        return slot.card
      }
    }
    return undefined
  }

  /** Forgets a card that was answered from it or refused as stale; false when it was already gone. */
  drop(card: C, markSettled = true): boolean {
    const key = this.cardKey(card)
    for (const [slotKey, slot] of this.slots) {
      if (slot.card && this.cardKey(slot.card) === key) {
        this.slots.delete(slotKey)
        slot.retired = { kind: 'closed' }
        if (markSettled) {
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
