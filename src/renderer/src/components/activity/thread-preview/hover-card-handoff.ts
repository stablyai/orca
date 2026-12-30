import { followPointerToHoverCard } from '@/lib/follow-pointer-to-hover-card'
import { glideHoverCard } from '@/lib/glide-hover-card'

// This soon after a card closed, the next row's opens at once.
const REOPEN_WINDOW_MS = 400

export type RowCard = {
  node: () => HTMLElement | null
  close: () => void
  cancelPending: () => void
}

// Module-level: rows share one card's worth of timing, and one pointer.
let openCard: RowCard | null = null
let lastCard: RowCard | null = null
let lastClosedAt = Number.NEGATIVE_INFINITY
/** The one card whose open delay is running. */
let pendingCard: RowCard | null = null
/** The pointer left an open card's row and may be heading for the card; `next` is the row it is over. */
let crossing: {
  card: RowCard
  stop: () => void
  next: { card: RowCard; open: () => void } | null
} | null = null

export function holdsSelection(node: HTMLElement | null): boolean {
  const selection = document.getSelection()
  return Boolean(node && selection?.isCollapsed === false && node.contains(selection.anchorNode))
}

export function opensAtOnce(): boolean {
  if (openCard) {
    // A card being copied from or typed in shouldn't be replaced in passing.
    const node = openCard.node()
    return !holdsSelection(node) && !node?.contains(document.activeElement)
  }
  return window.performance.now() - lastClosedAt < REOPEN_WINDOW_MS
}

/** Makes `card` the only one waiting to open. */
export function takePending(card: RowCard): void {
  pendingCard?.cancelPending()
  pendingCard = card
}

/** While the pointer may be crossing this row on its way to another's card, `open` waits for it to stop. */
export function waitForCrossing(card: RowCard, open: () => void): boolean {
  if (!crossing) {
    return false
  }
  if (!crossing.next) {
    crossing.next = { card, open }
  }
  return true
}

export function leaveCrossing(card: RowCard): void {
  if (crossing?.next?.card === card) {
    crossing.next = null
  }
}

export function endCrossing(card: RowCard): void {
  if (crossing?.card === card) {
    crossing.stop()
    crossing = null
  }
}

/** Keeps an open card while the pointer that left `row` heads for it; `onMiss` runs once it doesn't. */
export function startCrossing(
  card: RowCard,
  route: { row: HTMLElement; content: HTMLElement; leave: PointerEvent },
  onMiss: () => void
): void {
  endCrossing(card)
  const current: NonNullable<typeof crossing> = { card, stop: () => {}, next: null }
  crossing = current
  const stop = followPointerToHoverCard({
    row: route.row,
    card: route.content,
    leave: route.leave,
    onLand: () => endCrossing(card),
    onMiss: () => {
      endCrossing(card)
      onMiss()
      current.next?.open()
    }
  })
  if (crossing === current) {
    current.stop = stop
  }
}

/** Replaces whichever card is showing. The returned function records the close. */
export function showCard(card: RowCard, glides: boolean): (cold: boolean) => void {
  pendingCard?.cancelPending()
  pendingCard = null
  const previous = lastCard
  if (openCard && openCard !== card) {
    openCard.close()
  }
  openCard = card
  lastCard = card
  // The card is in place by the next frame, still before it paints.
  const frame =
    glides && previous && previous !== card
      ? window.requestAnimationFrame(() => glideHoverCard(previous.node(), card.node()))
      : undefined
  return (cold) => {
    if (frame !== undefined) {
      window.cancelAnimationFrame(frame)
    }
    endCrossing(card)
    if (openCard === card) {
      openCard = null
    }
    lastClosedAt = cold ? Number.NEGATIVE_INFINITY : window.performance.now()
  }
}

export function forgetCard(card: RowCard): void {
  if (lastCard === card) {
    lastCard = null
  }
  if (pendingCard === card) {
    pendingCard = null
  }
}
