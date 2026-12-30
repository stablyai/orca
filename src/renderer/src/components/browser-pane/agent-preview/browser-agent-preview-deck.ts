// Which agent-driven pages the floating preview shows, and in what order; pure so timers and IPC stay outside.

/** A card stays this long after main reports its page idle, then leaves unless pinned. */
export const PREVIEW_LINGER_MS = 8_000
/** A page counts as busy while its last agent command is this recent. */
export const PREVIEW_BUSY_MS = 2_500
/** Cards drawn behind the front one; deeper cards wait off screen. */
export const PREVIEW_MAX_VISIBLE = 4
export const PREVIEW_MAX_CARDS = 8
/** A person's flip keeps the front card in place for this long. */
const MANUAL_FLIP_HOLD_MS = 6_000
const MAX_DISMISSED = 64

export type PreviewCard = {
  pageId: string
  arrivalOrder: number
  active: boolean
  lastActivityAt: number
  inactiveSince: number | null
}

export type PreviewDeck = {
  /** Last is the front card. */
  cards: readonly PreviewCard[]
  nextArrivalOrder: number
  pinned: boolean
  collapsed: boolean
  lastManualFlipAt: number
  /** Closed by the person; shown again only after the agent goes idle and returns. */
  dismissed: readonly string[]
}

export const EMPTY_PREVIEW_DECK: PreviewDeck = {
  cards: [],
  nextArrivalOrder: 0,
  pinned: false,
  collapsed: false,
  lastManualFlipAt: Number.NEGATIVE_INFINITY,
  dismissed: []
}

export function isPreviewCardBusy(card: PreviewCard, now: number): boolean {
  return card.active && now - card.lastActivityAt < PREVIEW_BUSY_MS
}

function withFront(cards: readonly PreviewCard[], card: PreviewCard): PreviewCard[] {
  return [...cards.filter((c) => c.pageId !== card.pageId), card]
}

function capCards(cards: PreviewCard[]): PreviewCard[] {
  return cards.length > PREVIEW_MAX_CARDS ? cards.slice(cards.length - PREVIEW_MAX_CARDS) : cards
}

export function applyPreviewActivity(
  deck: PreviewDeck,
  pageId: string,
  active: boolean,
  now: number,
  isShown: (pageId: string) => boolean
): PreviewDeck {
  const existing = deck.cards.find((c) => c.pageId === pageId)
  if (!active) {
    const dismissed = deck.dismissed.filter((id) => id !== pageId)
    if (!existing) {
      return dismissed.length === deck.dismissed.length ? deck : { ...deck, dismissed }
    }
    const idle: PreviewCard = { ...existing, active: false, inactiveSince: now }
    return {
      ...deck,
      dismissed,
      cards: deck.cards.map((c) => (c.pageId === pageId ? idle : c))
    }
  }
  if (deck.dismissed.includes(pageId)) {
    return deck
  }
  const card: PreviewCard = {
    pageId,
    arrivalOrder: existing?.arrivalOrder ?? deck.nextArrivalOrder,
    active: true,
    lastActivityAt: now,
    inactiveSince: null
  }
  const frontIndex = deck.cards.findLastIndex((c) => isShown(c.pageId))
  const front = deck.cards[frontIndex]
  const flipHeld = now - deck.lastManualFlipAt < MANUAL_FLIP_HOLD_MS
  if (!existing) {
    // A new page goes behind a front card the person just chose, otherwise in front.
    const insertAt = flipHeld && front ? frontIndex : deck.cards.length
    const cards = [...deck.cards.slice(0, insertAt), card, ...deck.cards.slice(insertAt)]
    return { ...deck, nextArrivalOrder: deck.nextArrivalOrder + 1, cards: capCards(cards) }
  }
  // A working agent takes the front only from an idle front card the person did not just choose.
  if (
    front &&
    front.pageId !== pageId &&
    isShown(pageId) &&
    !flipHeld &&
    !isPreviewCardBusy(front, now)
  ) {
    return { ...deck, cards: withFront(deck.cards, card) }
  }
  return { ...deck, cards: deck.cards.map((c) => (c.pageId === pageId ? card : c)) }
}

/** Drops cards idle past the linger window; a pinned deck keeps everything. */
export function reapPreviewDeck(deck: PreviewDeck, now: number): PreviewDeck {
  if (deck.pinned) {
    return deck
  }
  const cards = deck.cards.filter(
    (c) => c.active || c.inactiveSince === null || now - c.inactiveSince < PREVIEW_LINGER_MS
  )
  return cards.length === deck.cards.length ? deck : { ...deck, cards }
}

/** When the next reap could change the deck, or null when nothing is lingering. */
export function nextPreviewReapAt(deck: PreviewDeck): number | null {
  if (deck.pinned) {
    return null
  }
  let next: number | null = null
  for (const card of deck.cards) {
    if (!card.active && card.inactiveSince !== null) {
      const due = card.inactiveSince + PREVIEW_LINGER_MS
      next = next === null ? due : Math.min(next, due)
    }
  }
  return next
}

export function bringPreviewCardToFront(
  deck: PreviewDeck,
  pageId: string,
  now: number
): PreviewDeck {
  const card = deck.cards.find((c) => c.pageId === pageId)
  if (!card) {
    return deck
  }
  return { ...deck, cards: withFront(deck.cards, card), lastManualFlipAt: now }
}

/** Sends the front card to the back, among the cards `isShown` keeps, so every page takes a turn. */
export function cyclePreviewDeck(
  deck: PreviewDeck,
  now: number,
  isShown: (pageId: string) => boolean = () => true
): PreviewDeck {
  const shown = deck.cards.filter((c) => isShown(c.pageId))
  const front = shown.at(-1)
  if (!front || shown.length < 2) {
    return deck
  }
  return {
    ...deck,
    cards: [front, ...deck.cards.filter((c) => c.pageId !== front.pageId)],
    lastManualFlipAt: now
  }
}

/** The front card's place among `cards` in arrival order, as "2/3"; null for a single card. */
export function previewDeckPosition(cards: readonly PreviewCard[]): string | null {
  const front = cards.at(-1)
  if (!front || cards.length < 2) {
    return null
  }
  const rank = cards.filter((c) => c.arrivalOrder < front.arrivalOrder).length + 1
  return `${rank}/${cards.length}`
}

export function dismissPreviewCard(deck: PreviewDeck, pageId: string): PreviewDeck {
  const card = deck.cards.find((c) => c.pageId === pageId)
  if (!card) {
    return deck
  }
  const cards = deck.cards.filter((c) => c.pageId !== pageId)
  // An idle page needs no dismissal mark; its next activity is a new visit.
  if (!card.active) {
    return { ...deck, cards }
  }
  const dismissed = [...deck.dismissed.filter((id) => id !== pageId), pageId].slice(-MAX_DISMISSED)
  return { ...deck, cards, dismissed }
}

/** The page closed: forget it entirely. */
export function forgetPreviewPage(deck: PreviewDeck, pageId: string): PreviewDeck {
  const cards = deck.cards.filter((c) => c.pageId !== pageId)
  const dismissed = deck.dismissed.filter((id) => id !== pageId)
  return cards.length === deck.cards.length && dismissed.length === deck.dismissed.length
    ? deck
    : { ...deck, cards, dismissed }
}

export function togglePreviewDeckPinned(deck: PreviewDeck, now: number): PreviewDeck {
  // Unpinning restarts every idle card's linger so nothing vanishes the instant the pin lifts.
  const cards = deck.pinned
    ? deck.cards.map((c) => (c.active ? c : { ...c, inactiveSince: now }))
    : deck.cards
  return { ...deck, pinned: !deck.pinned, cards }
}

export function togglePreviewDeckCollapsed(deck: PreviewDeck): PreviewDeck {
  return { ...deck, collapsed: !deck.collapsed }
}
