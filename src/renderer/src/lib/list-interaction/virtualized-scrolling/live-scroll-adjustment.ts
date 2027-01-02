import { elementScroll, type VirtualItem, type Virtualizer } from '@tanstack/react-virtual'
import type { ProgrammaticScrollMarks } from './programmatic-scroll-marks'

/** Past this gap the DOM's offset is movement the virtualizer has yet to hear of. */
export const UNSEEN_SCROLL_PX = 1

type ScrollVirtualizer = Virtualizer<HTMLDivElement, Element>
type ScrollToFn = ScrollVirtualizer['options']['scrollToFn']

/** A scroll made for growth inside a row, until the virtualizer measures that row again. */
type InnerGrowth = { key: VirtualItem['key']; size: number; moved: number }

const attachedVirtualizers = new WeakMap<HTMLElement, ScrollVirtualizer>()
const innerGrowths = new WeakMap<ScrollVirtualizer, InnerGrowth>()
const committedOptions = new WeakMap<ScrollVirtualizer, ScrollVirtualizer['options']>()
/** How far the reader scrolled, unreported, before a prepend's commit; held until that commit lands. */
const readerTravels = new WeakMap<ScrollVirtualizer, number>()

/** Call in a layout effect after the virtualizer's own, which writes the shift a prepend made. */
export function markLayoutCommitted(instance: ScrollVirtualizer): void {
  committedOptions.set(instance, instance.options)
  readerTravels.delete(instance)
}

/** Until then the scroller's offset belongs to the layout before this render. */
function isLayoutCommitted(instance: ScrollVirtualizer): boolean {
  return committedOptions.get(instance) === instance.options
}

function unseenMovement(expected: number, element: HTMLElement): number {
  const written = element.scrollTop
  // A shrink above the reader clamps the DOM offset to the new end; that is no unseen movement.
  const clamped =
    expected > written && written >= element.scrollHeight - element.clientHeight - UNSEEN_SCROLL_PX
  return clamped ? 0 : written - expected
}

const hasUnseenMovement = (expected: number, element: HTMLElement): boolean =>
  Math.abs(unseenMovement(expected, element)) > UNSEEN_SCROLL_PX

// Private in virtual-core 3.20: the correction a wheel or touch hold defers, which the DOM trails by.
export const heldOffset = (instance: ScrollVirtualizer): number => instance['_holdOffset']

/** Jumps to a row and takes the landing as read: until then loads and row sizes would not move the view. */
export function jumpToRow(instance: ScrollVirtualizer, index: number, edge: 'start' | 'end'): void {
  instance.scrollToIndex(index, { align: edge, behavior: 'auto' })
  const element = instance.scrollElement
  if (element) {
    // Its scroll event still counts: the list waits for the one of this write.
    instance.scrollOffset = element.scrollTop + heldOffset(instance)
  }
  const target = instance.getOffsetForIndex(index, edge)?.[0]
  const isAtTarget = Math.abs((target ?? 0) - (instance.scrollOffset ?? 0)) <= UNSEEN_SCROLL_PX
  const below = element ? element.scrollHeight - element.clientHeight - element.scrollTop : 0
  // Cut short by the list's end or waiting for a fling to stop, the command goes on.
  if (isAtTarget && below > UNSEEN_SCROLL_PX) {
    instance.cancelScroll()
  }
}

/** Whether the list has yet to put the view on a jump: after a fling, once rows reach it, or at a load's commit. */
export const isJumpInFlight = (instance: ScrollVirtualizer): boolean =>
  instance['scrollState'] !== null || unwrittenShift(instance) !== 0

// Also private: a prepend's shift, already in `scrollOffset` but not written to the DOM until the commit.
function unwrittenShift(instance: ScrollVirtualizer): number {
  const anchor = instance['pendingScrollAnchor']
  return anchor?.kind === 'anchor' ? anchor.delta : 0
}

function hasUnseenScroll(instance: ScrollVirtualizer): boolean {
  const element = instance.scrollElement
  return (
    element !== null &&
    hasUnseenMovement((instance.scrollOffset ?? 0) - heldOffset(instance), element)
  )
}

/** Call in a layout effect before the virtualizer's own, whose landing would undo an unreported scroll. */
export function noteReaderTravel(instance: ScrollVirtualizer): void {
  const element = instance.scrollElement
  const shift = unwrittenShift(instance)
  if (element && shift !== 0 && !readerTravels.has(instance)) {
    const drawnOffset = (instance.scrollOffset ?? 0) - heldOffset(instance) - shift
    readerTravels.set(instance, unseenMovement(drawnOffset, element))
  }
}

/** Whether a correction made while this render commits would act on a scroll the list has not heard of. */
export function readerMovedBeforeCommit(instance: ScrollVirtualizer): boolean {
  // Rows measure before any layout effect, and their corrections move the scroller.
  noteReaderTravel(instance)
  return !isLayoutCommitted(instance) && !readerTravels.has(instance) && hasUnseenScroll(instance)
}

function isAwaitingMeasure(instance: ScrollVirtualizer, { key, size }: InnerGrowth): boolean {
  const row = instance.elementsCache.get(key)
  return (
    row?.isConnected === true &&
    instance.measurementsCache[instance.indexFromElement(row)]?.size === size &&
    Math.abs(row.getBoundingClientRect().height - size) >= 1
  )
}

function unmeasuredInnerGrowth(instance: ScrollVirtualizer): InnerGrowth | undefined {
  const growth = innerGrowths.get(instance)
  if (growth && !isAwaitingMeasure(instance, growth)) {
    innerGrowths.delete(instance)
    return undefined
  }
  return growth
}

/** Where the reader is now, in the layout the virtualizer has measured. Scroll events trail the scroller. */
export function readerScrollOffset(instance: ScrollVirtualizer): number {
  const offset =
    instance.scrollElement && isLayoutCommitted(instance) && hasUnseenScroll(instance)
      ? instance.scrollElement.scrollTop + heldOffset(instance)
      : (instance.scrollOffset ?? 0) + (readerTravels.get(instance) ?? 0)
  return offset - (unmeasuredInnerGrowth(instance)?.moved ?? 0)
}

/** Whether a resize of this row moves everything the reader sees, and nothing scrolled for it yet. */
export function isRowAboveReader(item: VirtualItem, instance: ScrollVirtualizer): boolean {
  // At the very top, the last older row ends inside the space above the first row the reader had.
  const isOlderRowLanding = unwrittenShift(instance) !== 0 && !instance.itemSizeCache.has(item.key)
  const top = readerScrollOffset(instance)
  return (
    // The browser can round the offset down, so a row aligned to the top leaves a fraction of the one above.
    (isOlderRowLanding ? item.start <= top : item.end < top + 1) &&
    unmeasuredInnerGrowth(instance)?.key !== item.key
  )
}

/** Scrolls for growth inside the row being read, unless the list does when it measures that row. */
export function scrollForInnerGrowth(element: HTMLElement, delta: number): void {
  const instance = attachedVirtualizers.get(element)
  const row = instance?.getVirtualItemForOffset(readerScrollOffset(instance))
  if (row && instance?.shouldAdjustScrollPositionOnItemSizeChange?.(row, delta, instance)) {
    return
  }
  const previous = element.scrollTop
  element.scrollTop += delta
  if (!instance || !row) {
    return
  }
  const earlier = unmeasuredInnerGrowth(instance)
  const growth = {
    key: row.key,
    size: row.size,
    moved: element.scrollTop - previous + (earlier?.key === row.key ? earlier.moved : 0)
  }
  if (isAwaitingMeasure(instance, growth)) {
    innerGrowths.set(instance, growth)
  }
}

/** Applies a resize correction from where the scroller is, not from the last offset it reported. */
export function createLiveScrollToFn(
  marks: Pick<ProgrammaticScrollMarks, 'mark'>,
  onLanding?: (element: HTMLDivElement) => void
): ScrollToFn {
  return (offset, options, instance) => {
    const element = instance.scrollElement
    if (!element) {
      return
    }
    attachedVirtualizers.set(element, instance)
    const previous = element.scrollTop
    const isStale = options.adjustments !== undefined && hasUnseenMovement(offset, element)
    const travel = options.adjustments === undefined ? (readerTravels.get(instance) ?? 0) : 0
    elementScroll(isStale ? previous : offset + travel, options, instance)
    // Capture the clamped landing before later growth changes the height; its scroll event is asynchronous.
    if (element.scrollTop !== previous) {
      marks.mark(element.scrollTop)
      onLanding?.(element)
    }
  }
}
