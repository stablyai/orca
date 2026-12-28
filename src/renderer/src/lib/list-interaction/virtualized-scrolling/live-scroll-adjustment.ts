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
const movedBeforeCommit = new WeakMap<
  ScrollVirtualizer,
  { options: ScrollVirtualizer['options']; moved: boolean }
>()

/** Call in a layout effect after the virtualizer's own, which writes the shift a prepend made. */
export function markLayoutCommitted(instance: ScrollVirtualizer): void {
  committedOptions.set(instance, instance.options)
}

/** Until then the scroller's offset belongs to the layout before this render. */
function isLayoutCommitted(instance: ScrollVirtualizer): boolean {
  return committedOptions.get(instance) === instance.options
}

function hasUnseenMovement(expected: number, element: HTMLElement): boolean {
  const written = element.scrollTop
  // A shrink above the reader clamps the DOM offset to the new end; that is no unseen movement.
  const clamped =
    expected > written && written >= element.scrollHeight - element.clientHeight - UNSEEN_SCROLL_PX
  return Math.abs(written - expected) > UNSEEN_SCROLL_PX && !clamped
}

// Private in virtual-core 3.20: the correction a wheel or touch hold defers, which the DOM trails by.
const heldOffset = (instance: ScrollVirtualizer): number => instance['_holdOffset']

// Also private: a prepend's shift, already in `scrollOffset` but not written to the DOM until the commit.
function unwrittenShift(instance: ScrollVirtualizer): number {
  const anchor = instance['pendingScrollAnchor']
  return anchor?.kind === 'anchor' ? anchor.delta : 0
}

function hasUnseenScroll(instance: ScrollVirtualizer): boolean {
  const element = instance.scrollElement
  const expected = (instance.scrollOffset ?? 0) - heldOffset(instance) - unwrittenShift(instance)
  return element !== null && hasUnseenMovement(expected, element)
}

/** Decided once per render: the browser may clamp the corrections made while it commits. */
export function readerMovedBeforeCommit(instance: ScrollVirtualizer): boolean {
  const { options } = instance
  if (isLayoutCommitted(instance)) {
    return false
  }
  let render = movedBeforeCommit.get(instance)
  if (render?.options !== options) {
    render = { options, moved: hasUnseenScroll(instance) }
    movedBeforeCommit.set(instance, render)
  }
  return render.moved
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
      : (instance.scrollOffset ?? 0)
  return offset - (unmeasuredInnerGrowth(instance)?.moved ?? 0)
}

/** Whether a resize of this row moves everything the reader sees, and nothing scrolled for it yet. */
export function isRowAboveReader(item: VirtualItem, instance: ScrollVirtualizer): boolean {
  // At the very top, the last older row ends inside the space above the first row the reader had.
  const isOlderRowLanding = unwrittenShift(instance) !== 0 && !instance.itemSizeCache.has(item.key)
  return (
    (isOlderRowLanding ? item.start : item.end) <= readerScrollOffset(instance) &&
    unmeasuredInnerGrowth(instance)?.key !== item.key
  )
}

/** Scrolls for growth inside the row being read. */
export function scrollForInnerGrowth(element: HTMLElement, delta: number): void {
  const instance = attachedVirtualizers.get(element)
  const row = instance?.getVirtualItemForOffset(readerScrollOffset(instance))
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
    elementScroll(isStale ? previous : offset, options, instance)
    // Capture the clamped landing before later growth changes the height; its scroll event is asynchronous.
    if (element.scrollTop !== previous) {
      marks.mark(element.scrollTop)
      onLanding?.(element)
    }
  }
}
