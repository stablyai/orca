// Scroll events trail the scroller, so a correction built on the virtualizer's own offset would undo
// the reader's latest movement. These read the scroller itself. Every read of virtual-core's (3.20)
// private state stays in this file.

import {
  elementScroll,
  type VirtualItem,
  type Virtualizer,
  type VirtualizerOptions
} from '@tanstack/react-virtual'
import type { ProgrammaticScrollMarks } from './programmatic-scroll-marks'

/** Past this gap the DOM's offset is movement the virtualizer has yet to hear of. */
export const UNSEEN_SCROLL_PX = 1

type ScrollVirtualizer = Virtualizer<HTMLDivElement, Element>

/** A scroll made for growth inside a row, until the layout has that row's new height. */
type InnerScroll = { key: VirtualItem['key']; index: number; size: number; moved: number }

const virtualizers = new WeakMap<HTMLElement, ScrollVirtualizer>()
const innerScrolls = new WeakMap<ScrollVirtualizer, InnerScroll>()

function hasMoved(expected: number, element: HTMLDivElement): boolean {
  return Math.abs(element.scrollTop - expected) > UNSEEN_SCROLL_PX
}

/** The browser already moved the scroller up to a shorter content's end. */
function isClampedToEnd(expected: number, element: HTMLDivElement): boolean {
  return (
    expected > element.scrollTop &&
    element.scrollTop >= element.scrollHeight - element.clientHeight - UNSEEN_SCROLL_PX
  )
}

/** The scroller's movement the virtualizer has yet to hear of. */
function unseenMovement(instance: ScrollVirtualizer): number {
  const element = instance.scrollElement
  if (!element || instance.scrollOffset === null) {
    return 0
  }
  // `_toLayoutOffset` adds what the layout is ahead by: a held correction, or a prepend not yet committed.
  const expected = instance.scrollOffset - instance['_toLayoutOffset'](0)
  return hasMoved(expected, element) && !isClampedToEnd(expected, element)
    ? element.scrollTop - expected
    : 0
}

function unmeasuredInnerScroll(instance: ScrollVirtualizer): InnerScroll | undefined {
  const inner = innerScrolls.get(instance)
  if (!inner) {
    return undefined
  }
  const rows = instance.measurementsCache
  // Older rows landing above shift the index.
  const row =
    rows[inner.index]?.key === inner.key
      ? rows[inner.index]
      : rows.find((item) => item.key === inner.key)
  if (row?.size !== inner.size || !isAwaitingMeasure(instance, row)) {
    innerScrolls.delete(instance)
    return undefined
  }
  inner.index = row.index
  return inner
}

function isAwaitingMeasure(instance: ScrollVirtualizer, row: VirtualItem): boolean {
  const element = instance.elementsCache.get(row.key)
  return (
    element?.isConnected === true &&
    Math.abs(element.getBoundingClientRect().height - row.size) >= 1
  )
}

/** Where the reader is now, in the coordinates of the virtualizer's `measurementsCache`. */
export function readerScrollOffset(instance: ScrollVirtualizer): number {
  const inner = unmeasuredInnerScroll(instance)
  if (inner && instance.scrollElement) {
    // Its scroll event may have come already, so this holds whatever the virtualizer has heard of.
    return instance.scrollElement.scrollTop + instance['_toLayoutOffset'](0) - inner.moved
  }
  return (instance.scrollOffset ?? 0) + unseenMovement(instance)
}

/** Whether a resize of this item moves everything the reader sees. */
export function isItemAboveReader(item: VirtualItem, instance: ScrollVirtualizer): boolean {
  return item.end <= readerScrollOffset(instance)
}

/** Scrolls for growth inside the row being read, which the virtualizer has yet to measure. Returns
 *  where that landed, or null when nothing moved. */
export function scrollForInnerGrowth(element: HTMLElement, delta: number): number | null {
  const instance = virtualizers.get(element)
  const row = instance?.getVirtualItemForOffset(readerScrollOffset(instance))
  const previous = element.scrollTop
  element.scrollTop += delta
  const landing = element.scrollTop
  // Measured first, the layout already has the growth.
  if (instance && row && isAwaitingMeasure(instance, row)) {
    const earlier = unmeasuredInnerScroll(instance)
    innerScrolls.set(instance, {
      key: row.key,
      index: row.index,
      size: row.size,
      moved: landing - previous + (earlier?.key === row.key ? earlier.moved : 0)
    })
  }
  return landing === previous ? null : landing
}

function scrollWithLiveAdjustment(
  offset: number,
  { adjustments, behavior }: Parameters<typeof elementScroll>[1],
  instance: ScrollVirtualizer
): void {
  const element = instance.scrollElement
  if (!adjustments || !element) {
    elementScroll(offset, { adjustments, behavior }, instance)
    return
  }
  // A prepend's own shift is written once its commit lands, so leave it out here.
  const expected = offset - (instance['_toLayoutOffset'](0) - instance['_holdOffset'])
  const keepsExpected =
    !hasMoved(expected, element) || (adjustments < 0 && isClampedToEnd(expected, element))
  elementScroll(
    (keepsExpected ? expected : element.scrollTop) + adjustments,
    { behavior },
    instance
  )
}

/** A `scrollToFn` that applies resize corrections from where the scroller is, any other write as
 *  given, and marks each landing as the app's own. */
export function createLiveScrollToFn(
  marks: Pick<ProgrammaticScrollMarks, 'mark'>,
  onLanding?: (element: HTMLDivElement) => void
): VirtualizerOptions<HTMLDivElement, Element>['scrollToFn'] {
  return (offset, options, instance) => {
    const element = instance.scrollElement
    const previous = element?.scrollTop
    scrollWithLiveAdjustment(offset, options, instance)
    // Read the clamped landing before later growth changes the height; its scroll event is asynchronous.
    if (element && element.scrollTop !== previous) {
      marks.mark(element.scrollTop)
      onLanding?.(element)
    }
  }
}

/** Runs in each commit before the virtualizer's own effect, which writes a prepend's position from
 *  its last reported offset: hand it the reader's. */
export function prepareLiveScrollCommit(instance: ScrollVirtualizer): void {
  if (instance.scrollElement) {
    virtualizers.set(instance.scrollElement, instance)
  }
  if (instance['pendingScrollAnchor']?.kind === 'anchor' && instance.scrollOffset !== null) {
    instance.scrollOffset += unseenMovement(instance)
  }
}

/** `scrollToOffset`, whose target holds from the write on. The virtualizer drops every correction
 *  between a command and its scroll event. */
export function jumpToOffset(instance: ScrollVirtualizer, offset: number): void {
  instance.scrollToOffset(offset, { behavior: 'auto' })
  const target = instance['scrollState']?.lastTargetOffset
  const element = instance.scrollElement
  // A momentum scroll can postpone the write, and a finger can refuse it.
  if (target !== undefined && element && !hasMoved(target - instance['_holdOffset'], element)) {
    innerScrolls.delete(instance)
    instance.scrollOffset = target
  }
}

/** Whether a jump has moved the scroller to rows the virtualizer has yet to lay out. */
export function hasUnreportedJump(instance: ScrollVirtualizer): boolean {
  return unseenMovement(instance) !== 0 && instance['_awaitingCommandReadBack']()
}

/** The drawn rows where `measurementsCache` has them; a held correction draws them shifted. */
export function drawnLayoutRows(instance: ScrollVirtualizer): readonly VirtualItem[] {
  const rows = instance.getVirtualItems()
  return instance['_holdOffset'] === 0
    ? rows
    : rows.map((item) => instance.measurementsCache[item.index] ?? item)
}
