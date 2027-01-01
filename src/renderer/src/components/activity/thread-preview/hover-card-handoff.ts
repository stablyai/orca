import { followPointerToHoverCard } from '@/components/activity/thread-preview/follow-pointer-to-hover-card'
import { glideHoverCard } from '@/components/activity/thread-preview/glide-hover-card'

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
type WaitingRow = { card: RowCard; open: () => void }
let heldCard: RowCard | null = null
let deferred: WaitingRow | null = null
/** The pointer left an open card's row and may be heading for the card; `next` is the row it is over. */
let crossing: {
  card: RowCard
  row: HTMLElement
  stop: () => void
  onEnd?: () => void
  next: WaitingRow | null
} | null = null

export function holdsSelection(node: HTMLElement | null): boolean {
  const selection = document.getSelection()
  return Boolean(node && selection?.isCollapsed === false && node.contains(selection.anchorNode))
}

/** Portaled menus and inline edits can keep a card open even after its trigger loses focus. */
export function holdCard(card: RowCard): () => void {
  heldCard = card
  return () => {
    if (heldCard !== card) {
      return
    }
    heldCard = null
    // Let the owner commit its close before opening the row still under the pointer.
    if (deferred) {
      queueMicrotask(() => {
        if (!heldCard && deferred) {
          const { open } = deferred
          deferred = null
          open()
        }
      })
    }
  }
}

export function waitForHeldCard(card: RowCard, open: () => void): boolean {
  if (!heldCard || heldCard === card) {
    return false
  }
  if (deferred?.card !== card) {
    deferred = { card, open }
  }
  return true
}

export function cancelDeferredHandoff(): void {
  deferred = null
}

export function cardInUse(): boolean {
  const node = openCard?.node()
  return Boolean(node && (holdsSelection(node) || node.contains(document.activeElement)))
}

export function opensAtOnce(): boolean {
  return openCard !== null || window.performance.now() - lastClosedAt < REOPEN_WINDOW_MS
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

export function cancelHandoff(card: RowCard): void {
  if (deferred?.card === card) {
    deferred = null
  }
  if (crossing?.next?.card === card) {
    crossing.next = null
  }
}

/** Keep a list's order stable until its own row-to-card crossing finishes. */
export function afterRowCardCrossing(selector: string, release: () => void): void {
  if (crossing?.row.closest(selector)) {
    crossing.onEnd = release
  } else {
    release()
  }
}

export function endCrossing(card: RowCard): void {
  if (crossing?.card === card) {
    const { stop, onEnd } = crossing
    crossing = null
    stop()
    onEnd?.()
  }
}

/** Keeps an open card while the pointer that left `row` heads for it; `onMiss` runs once it doesn't. */
export function startCrossing(
  card: RowCard,
  route: { row: HTMLElement; content: HTMLElement; leave: PointerEvent },
  onMiss: () => void
): void {
  endCrossing(card)
  const current: NonNullable<typeof crossing> = { card, row: route.row, stop: () => {}, next: null }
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
  deferred = null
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
