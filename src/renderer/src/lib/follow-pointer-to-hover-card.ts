import { inHoverCardGraceArea, type Point } from './hover-card-grace-area'

// A pointer that stalls outside the gap isn't on its way to the card.
const STALL_MS = 40
// A longer pause in the gap, but not forever: a webview or another window may have taken the pointer.
const GAP_STALL_MS = 120
const SLOW_PX_PER_MS = 0.1

type Box = Pick<DOMRect, 'left' | 'top' | 'right' | 'bottom'>

const clamp = (value: number, min: number, max: number): number =>
  Math.max(min, Math.min(max, value))

/** The strip between facing edges, as long as the shorter of the two. */
function inGap({ x, y }: Point, row: Box, card: Box): boolean {
  const shorter = (vertical: boolean): Box => {
    const length = (box: Box): number => (vertical ? box.bottom - box.top : box.right - box.left)
    return length(card) > length(row) ? row : card
  }
  const between = (value: number, from: number, to: number): boolean =>
    value >= from - 1 && value <= to + 1
  if (card.left >= row.right || card.right <= row.left) {
    const { top, bottom } = shorter(true)
    const [from, to] = card.left >= row.right ? [row.right, card.left] : [card.right, row.left]
    return between(x, from, to) && y >= top && y <= bottom
  }
  const { left, right } = shorter(false)
  const [from, to] = card.top >= row.bottom ? [row.bottom, card.top] : [card.bottom, row.top]
  return between(y, from, to) && x >= left && x <= right
}

/** Follows a pointer that left `row`: `onLand` once it is back on the row or on the card, `onMiss` once
 *  it stops heading for the card. Either may be called before this returns. */
export function followPointerToHoverCard({
  row,
  card,
  leave,
  onLand,
  onMiss
}: {
  row: HTMLElement
  card: HTMLElement
  leave: Pick<PointerEvent, 'clientX' | 'clientY' | 'relatedTarget' | 'timeStamp'>
  onLand: () => void
  onMiss: () => void
}): () => void {
  const rowBox = row.getBoundingClientRect()
  // A fast move can report its destination as the leave coordinate.
  const exit = {
    x: clamp(leave.clientX, rowBox.left, rowBox.right),
    y: clamp(leave.clientY, rowBox.top, rowBox.bottom)
  }
  let last = { x: leave.clientX, y: leave.clientY, at: leave.timeStamp }
  let stall: number | undefined
  let stallFrame = 0

  const clearStall = (): void => {
    window.clearTimeout(stall)
    window.cancelAnimationFrame(stallFrame)
  }
  const stop = (): void => {
    clearStall()
    document.removeEventListener('pointermove', onMove, true)
  }
  const miss = (): void => {
    stop()
    onMiss()
  }
  const judge = (point: Point, slow: boolean): void => {
    clearStall()
    const cardBox = card.getBoundingClientRect()
    const gap = inGap(point, rowBox, cardBox)
    if (!gap && (slow || !inHoverCardGraceArea(point, exit, cardBox))) {
      miss()
      return
    }
    // After a busy main thread, moves already queued arrive before the next frame; let them count.
    stall = window.setTimeout(
      () => {
        stallFrame = window.requestAnimationFrame(miss)
      },
      gap ? GAP_STALL_MS : STALL_MS
    )
  }
  function onMove(event: PointerEvent): void {
    if (
      event.target instanceof Node &&
      (card.contains(event.target) || row.contains(event.target))
    ) {
      stop()
      onLand()
      return
    }
    const point = { x: event.clientX, y: event.clientY }
    // When it happened, not when a busy main thread got to it.
    const elapsed = event.timeStamp - last.at
    const slow =
      elapsed > 0 && Math.hypot(point.x - last.x, point.y - last.y) < elapsed * SLOW_PX_PER_MS
    last = { ...point, at: event.timeStamp }
    judge(point, slow)
  }

  if (leave.relatedTarget instanceof Node && card.contains(leave.relatedTarget)) {
    onLand()
    return stop
  }
  document.addEventListener('pointermove', onMove, { capture: true, passive: true })
  judge(last, false)
  return stop
}
