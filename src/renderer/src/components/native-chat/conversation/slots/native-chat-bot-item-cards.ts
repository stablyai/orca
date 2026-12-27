// Puts the bot's part of each turn in a card headed by the items it is about. Rows stay their own
// slots, so the window still measures and streams them one by one; each only knows which edges of the
// card it draws.
import {
  nativeChatBotTurns,
  type NativeChatBotTurn,
  type NativeChatBotTurnItem,
  type NativeChatBotTurnSource
} from '#shared/native-chat/transcript/bot-chat/native-chat-bot-turn-items'
import type { NativeChatRowTypography } from '../../viewport/virtualization/native-chat-row-height-estimate'
import type { NativeChatTranscriptSlotsInput } from './native-chat-transcript-input'
import type {
  NativeChatMessageSlot,
  NativeChatTranscriptSlot
} from './native-chat-transcript-slots'

export type NativeChatItemCardEdges = {
  items: readonly NativeChatBotTurnItem[]
  /** About no item: whose mail the reply answers. */
  sources?: readonly NativeChatBotTurnSource[]
  /** Draws the header, when it names items or sources; false when the row above is in the same card. */
  opens: boolean
  /** Ends the card; false when the row below carries it on. */
  closes: boolean
}

export type NativeChatItemCardFields = {
  itemCard?: NativeChatItemCardEdges
  /** Where the bot's face stands: beside what the row draws, or beside its turn bar alone. */
  botFace?: 'row' | 'bar'
  /** What the card adds to the row's own estimate. */
  cardPx?: number
}

const HEADER_PX = 36
const EDGE_PADDING_PX = 12
const NO_RECORDS: NativeChatBotTurn = { items: [] }

/** Something the bot said or left in its turn, rather than what a person typed or what woke it. */
export function nativeChatSlotDrawsForBot(slot: NativeChatMessageSlot): boolean {
  return (
    slot.message.role !== 'user' &&
    (slot.drawsMessage || slot.turnDiff !== undefined || slot.openedPullRequests !== undefined)
  )
}

export function sameNativeChatBotItems(
  a: readonly NativeChatBotTurnItem[],
  b: readonly NativeChatBotTurnItem[]
): boolean {
  return a.length === b.length && a.every(({ uid }) => b.some((item) => item.uid === uid))
}

function placeInCards(
  slots: readonly NativeChatTranscriptSlot[],
  turns: ReadonlyMap<string, NativeChatBotTurn>
): NativeChatTranscriptSlot[] {
  /** Turns the bot replied in: their replies get a card even when they are about no item. */
  const answered = new Set(
    slots.flatMap((slot) =>
      slot.kind === 'message' && slot.drawsMessage && slot.message.role === 'assistant'
        ? [slot.turnKey]
        : []
    )
  )
  let above: { card: NativeChatItemCardEdges; turnKey: string } | undefined
  return slots.map((slot) => {
    const { turnKey } = slot
    const turn =
      turnKey === undefined
        ? undefined
        : (turns.get(turnKey) ?? (answered.has(turnKey) ? NO_RECORDS : undefined))
    if (slot.kind !== 'message' || turnKey === undefined || !turn) {
      above = undefined
      return slot
    }
    const { items, sources } = turn
    // Turns about no item share nothing, so each has its own card.
    const carriesOn =
      above !== undefined &&
      sameNativeChatBotItems(above.card.items, items) &&
      (items.length > 0 || above.turnKey === turnKey)
    const barAlone = slot.status !== undefined && !slot.drawsMessage
    const draws = nativeChatSlotDrawsForBot(slot) || (barAlone && carriesOn)
    if (!draws || (items.length === 0 && !answered.has(turnKey))) {
      above = undefined
      return slot
    }
    if (above && carriesOn) {
      above.card.closes = false
    }
    const card = { items, ...(sources ? { sources } : {}), opens: !carriesOn, closes: true }
    above = { card, turnKey }
    return { ...slot, itemCard: card, ...(barAlone ? { statusAbove: true } : {}) }
  })
}

/** One face for each card, or else for each turn the bot's side draws. */
function placeFaces(slots: readonly NativeChatTranscriptSlot[]): NativeChatTranscriptSlot[] {
  const faced = new Set<string>()
  const placed = slots.map((slot) => {
    if (slot.kind !== 'message') {
      return slot
    }
    const { itemCard, turnKey } = slot
    const draws = itemCard
      ? itemCard.opens
      : nativeChatSlotDrawsForBot(slot) && (turnKey === undefined || !faced.has(turnKey))
    if (turnKey !== undefined && (draws || itemCard)) {
      faced.add(turnKey)
    }
    return draws ? { ...slot, botFace: 'row' as const } : slot
  })
  return placed.map((slot) =>
    slot.kind === 'message' && slot.status && slot.turnKey && !faced.has(slot.turnKey)
      ? { ...slot, botFace: 'bar' as const }
      : slot
  )
}

/** The slots as they are without item cards. Find reads every row, so its chat has faces but no cards. */
export function placeNativeChatBotItemCards(
  slots: NativeChatTranscriptSlot[],
  { itemCards, unfoldBotUpdates, messages, turnKeys, workers = [] }: NativeChatTranscriptSlotsInput
): NativeChatTranscriptSlot[] {
  if (!itemCards) {
    return slots
  }
  return placeFaces(
    unfoldBotUpdates ? slots : placeInCards(slots, nativeChatBotTurns(messages, turnKeys, workers))
  )
}

function cardPx({ items, sources, opens, closes }: NativeChatItemCardEdges): number {
  return (
    (opens ? EDGE_PADDING_PX + (items.length > 0 || sources ? HEADER_PX : 0) : 0) +
    (closes ? EDGE_PADDING_PX : 0)
  )
}

/** Adds what cards draw to the estimates; runs after every other charge. */
export function chargeNativeChatBotItemCards(
  slots: readonly NativeChatTranscriptSlot[],
  typography: NativeChatRowTypography | undefined
): void {
  for (const slot of slots) {
    if (slot.kind === 'message' && slot.itemCard) {
      slot.cardPx = Math.round(cardPx(slot.itemCard) * (typography?.spacingScale ?? 1))
      slot.estimatedHeight += slot.cardPx
    }
  }
}
