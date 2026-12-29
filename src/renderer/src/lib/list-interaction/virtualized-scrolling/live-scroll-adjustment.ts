import {
  elementScroll,
  observeElementOffset,
  type VirtualItem,
  type Virtualizer
} from '@tanstack/react-virtual'
import type { ProgrammaticScrollMarks } from './programmatic-scroll-marks'

/** Past this gap the DOM's offset is movement the virtualizer has yet to hear of. */
export const UNSEEN_SCROLL_PX = 1

type ScrollVirtualizer = Virtualizer<HTMLDivElement, Element>
type ScrollToFn = ScrollVirtualizer['options']['scrollToFn']

/** A scroll made for growth inside a row, until the virtualizer measures that row again. */
type InnerGrowth = { key: VirtualItem['key']; size: number; moved: number }

type ObserveOffset = ScrollVirtualizer['options']['observeElementOffset']
type OffsetReport = Parameters<ObserveOffset>[1]
const writeReports = new WeakMap<ScrollVirtualizer, OffsetReport>()

/** The virtualizer's own observer, which `createLiveScrollToFn` also tells where each write landed. */
export const observeLiveOffset: ObserveOffset = (instance, report) => {
  let landed: number | null = null
  writeReports.set(instance, (offset, isScrolling) => {
    landed = offset
    report(offset, isScrolling)
  })
  return observeElementOffset(instance, (offset, isScrolling) => {
    // The write's own scroll event, rounded by the browser: not a scroll by the reader.
    if (isScrolling && offset === landed) {
      return
    }
    landed = null
    report(offset, isScrolling)
  })
}

const attachedVirtualizers = new WeakMap<HTMLElement, ScrollVirtualizer>()
const innerGrowths = new WeakMap<ScrollVirtualizer, InnerGrowth>()
const committedOptions = new WeakMap<ScrollVirtualizer, ScrollVirtualizer['options']>()

/** Call in a layout effect after the virtualizer's own, which writes the shift a prepend made. */
export function markLayoutCommitted(instance: ScrollVirtualizer): void {
  committedOptions.set(instance, instance.options)
}

/** Until then the scroller's offset belongs to the layout before this render. */
export function isLayoutCommitted(instance: ScrollVirtualizer): boolean {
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

export function hasUnseenScroll(instance: ScrollVirtualizer): boolean {
  const element = instance.scrollElement
  return (
    element !== null &&
    hasUnseenMovement((instance.scrollOffset ?? 0) - heldOffset(instance), element)
  )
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
  return (
    item.end <= readerScrollOffset(instance) && unmeasuredInnerGrowth(instance)?.key !== item.key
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
    // Reported at once, not a scroll event later: rows measured or loaded in between still count.
    // Not a correction to a layout yet to land, which the scroller cannot show, nor a hidden scroller.
    const isLanded = options.adjustments === undefined || isLayoutCommitted(instance)
    if (isLanded && options.behavior !== 'smooth' && element.clientHeight > 0) {
      writeReports.get(instance)?.(element.scrollTop, instance.isScrolling)
    }
  }
}
