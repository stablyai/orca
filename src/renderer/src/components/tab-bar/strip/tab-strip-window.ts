import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { TAB_STRIP_GAP_PX, TAB_STRIP_INSET_PX } from './tab-strip-pill-metrics'
import { findTabStripSlot } from './tab-strip-slot-geometry'
import { TAB_PILL_MIN_WIDTH_PX } from './tab-width-rules'

/** Overflowing tabs sit at their minimum width (tab-width-rules.ts), so unmounted runs need no measuring. */
export const TAB_STRIP_WINDOW_SLOT_PX = TAB_PILL_MIN_WIDTH_PX
const TAB_STRIP_WINDOW_STRIDE_PX = TAB_STRIP_WINDOW_SLOT_PX + TAB_STRIP_GAP_PX
/** Below this every tab renders; at this count the minimum widths alone overflow any pane. */
export const TAB_STRIP_WINDOW_MIN_TABS = 100
// Snap range edges so scrolling re-renders once per block of tabs, not per frame.
const WINDOW_BLOCK = 16

/** Width of a spacer standing in for `slotCount` unmounted tabs; flex gap supplies the two outer gaps. */
export function computeTabStripGapWidthPx(
  slotCount: number,
  slotWidths?: readonly number[],
  start = 0
): number {
  if (slotCount <= 0) {
    return 0
  }
  if (!slotWidths) {
    return slotCount * TAB_STRIP_WINDOW_SLOT_PX + (slotCount - 1) * TAB_STRIP_GAP_PX
  }
  let width = (slotCount - 1) * TAB_STRIP_GAP_PX
  for (let index = start; index < start + slotCount; index++) {
    width += slotWidths[index] ?? TAB_STRIP_WINDOW_SLOT_PX
  }
  return width
}

export type TabStripRange = { start: number; end: number }

export type TabStripSegment =
  | { kind: 'tabs'; start: number; end: number }
  | { kind: 'gap'; start: number; end: number }

/** Tabs to mount: the viewport plus one viewport each side; null renders every tab. */
export function computeTabStripRange(
  count: number,
  scrollLeft: number,
  viewportWidth: number,
  slotWidths?: readonly number[]
): TabStripRange | null {
  if (count < TAB_STRIP_WINDOW_MIN_TABS) {
    return null
  }
  if (!slotWidths) {
    const perView = Math.max(1, Math.ceil(viewportWidth / TAB_STRIP_WINDOW_STRIDE_PX))
    const first = Math.floor(
      Math.max(0, scrollLeft - TAB_STRIP_INSET_PX) / TAB_STRIP_WINDOW_STRIDE_PX
    )
    const start = Math.max(0, Math.floor((first - perView) / WINDOW_BLOCK) * WINDOW_BLOCK)
    const end = Math.min(count, Math.ceil((first + 2 * perView) / WINDOW_BLOCK) * WINDOW_BLOCK)
    return { start, end: Math.max(end, Math.min(count, start + WINDOW_BLOCK)) }
  }
  const windowStartPx = Math.max(0, scrollLeft - viewportWidth - TAB_STRIP_INSET_PX)
  const windowEndPx = Math.max(0, scrollLeft - TAB_STRIP_INSET_PX) + 2 * viewportWidth
  let firstInWindow = -1
  let lastInWindow = 0
  let offsetPx = 0
  for (let index = 0; index < count; index++) {
    const slotWidth = slotWidths[index] ?? TAB_STRIP_WINDOW_SLOT_PX
    const slotRight = offsetPx + slotWidth
    if (firstInWindow === -1 && slotRight > windowStartPx) {
      firstInWindow = index
    }
    if (offsetPx < windowEndPx) {
      lastInWindow = index
    } else if (firstInWindow !== -1) {
      break
    }
    offsetPx = slotRight + TAB_STRIP_GAP_PX
  }
  const first = firstInWindow === -1 ? count - 1 : firstInWindow
  const last = Math.max(first, lastInWindow)
  const start = Math.max(0, Math.floor(first / WINDOW_BLOCK) * WINDOW_BLOCK)
  const end = Math.min(count, Math.ceil((last + 1) / WINDOW_BLOCK) * WINDOW_BLOCK)
  return { start, end: Math.max(end, Math.min(count, start + WINDOW_BLOCK)) }
}

/** Mounted runs and the gaps between them; `keptIndices` stay mounted at their own place in the order. */
export function buildTabStripSegments(
  count: number,
  range: TabStripRange | null,
  keptIndices: readonly number[]
): TabStripSegment[] {
  // Why clamp: the range follows scroll in a layout effect, so the render that closes tabs still holds the old one.
  if (range === null || count < TAB_STRIP_WINDOW_MIN_TABS) {
    return count > 0 ? [{ kind: 'tabs', start: 0, end: count }] : []
  }
  const end = Math.min(range.end, count)
  const runs: [number, number][] = [[Math.min(range.start, end), end]]
  for (const index of keptIndices) {
    if (index >= 0 && index < count) {
      runs.push([index, index + 1])
    }
  }
  runs.sort((a, b) => a[0] - b[0])
  const segments: TabStripSegment[] = []
  let cursor = 0
  for (const [start, end] of runs) {
    if (end <= cursor) {
      continue
    }
    const from = Math.max(start, cursor)
    if (from > cursor) {
      segments.push({ kind: 'gap', start: cursor, end: from })
    }
    const last = segments.at(-1)
    if (last?.kind === 'tabs' && last.end === from) {
      last.end = end
    } else {
      segments.push({ kind: 'tabs', start: from, end })
    }
    cursor = end
  }
  if (cursor < count) {
    segments.push({ kind: 'gap', start: cursor, end: count })
  }
  return segments
}

function sameRange(a: TabStripRange | null, b: TabStripRange | null): boolean {
  return a === b || (a !== null && b !== null && a.start === b.start && a.end === b.end)
}

function slotIdOf(strip: HTMLElement, target: EventTarget | null): string | null {
  const slot =
    target instanceof Element ? target.closest<HTMLElement>('[data-tab-strip-slot]') : null
  return slot && strip.contains(slot) ? (slot.dataset.tabStripSlot ?? null) : null
}

export type TabStripWindowState = {
  range: TabStripRange | null
  /** The slot holding focus (rename input, keyboard focus), kept mounted so scrolling never drops it. */
  focusedSlotId: string | null
}

const UNWINDOWED: TabStripWindowState = { range: null, focusedSlotId: null }

/** Follow the strip's scroll, size and focus; re-renders only when the range moves a block or focus changes slot. */
export function useTabStripWindowState(
  stripRef: RefObject<HTMLElement | null>,
  count: number,
  subscribeToStripResize: (listener: () => void) => () => void,
  slotWidths?: readonly number[]
): TabStripWindowState {
  const [state, setState] = useState<TabStripWindowState>(() => {
    const range = computeTabStripRange(count, 0, 0, slotWidths)
    return range ? { range, focusedSlotId: null } : UNWINDOWED
  })
  useLayoutEffect(() => {
    const el = stripRef.current
    if (!el || count < TAB_STRIP_WINDOW_MIN_TABS) {
      setState(UNWINDOWED)
      return
    }
    const update = (focusTarget: EventTarget | null = document.activeElement): void => {
      const range = computeTabStripRange(count, el.scrollLeft, el.clientWidth, slotWidths)
      // Why read focus with the range: the first windowed render must already keep a focused tab (a rename) mounted.
      const focusedSlotId = slotIdOf(el, focusTarget)
      setState((previous) =>
        sameRange(previous.range, range) && previous.focusedSlotId === focusedSlotId
          ? previous
          : { range, focusedSlotId }
      )
    }
    update()
    let frame = 0
    const onScroll = (): void => {
      if (frame === 0) {
        frame = requestAnimationFrame(() => {
          frame = 0
          update()
        })
      }
    }
    const onFocusIn = (event: FocusEvent): void => update(event.target)
    const onFocusOut = (event: FocusEvent): void => update(event.relatedTarget)
    const onResize = (): void => update()
    el.addEventListener('scroll', onScroll, { passive: true })
    el.addEventListener('focusin', onFocusIn)
    el.addEventListener('focusout', onFocusOut)
    const unsubscribe = subscribeToStripResize(onResize)
    return () => {
      el.removeEventListener('scroll', onScroll)
      el.removeEventListener('focusin', onFocusIn)
      el.removeEventListener('focusout', onFocusOut)
      unsubscribe()
      cancelAnimationFrame(frame)
    }
  }, [count, slotWidths, stripRef, subscribeToStripResize])
  return state
}

export function notifyTabStripListeners(listenersRef: RefObject<Set<() => void>>): void {
  for (const listener of listenersRef.current) {
    listener()
  }
}

/** Call before the strip owner's scrolling effects: the strip's offset before this commit's own scrolls. */
export function useTabStripCommitStartScroll(
  stripRef: RefObject<HTMLElement | null>,
  listenersRef: RefObject<Set<() => void>>
): RefObject<number | null> {
  const startRef = useRef<number | null>(null)
  useLayoutEffect(() => {
    startRef.current =
      listenersRef.current.size === 0 ? null : (stripRef.current?.scrollLeft ?? null)
  })
  return startRef
}

/** Subscribe to the strip's shared resize observers: each one watches every tab, so a second set doubles that work. */
export function useTabStripListenerSubscribe(
  listenersRef: RefObject<Set<() => void>>
): (listener: () => void) => () => void {
  return useCallback(
    (listener: () => void): (() => void) => {
      listenersRef.current.add(listener)
      return () => {
        listenersRef.current.delete(listener)
      }
    },
    [listenersRef]
  )
}

/** Call last: re-notify strip listeners when this commit's effects scrolled the strip, since child listeners ran first. */
export function useNotifyTabStripScrollAfterCommit(
  stripRef: RefObject<HTMLElement | null>,
  listenersRef: RefObject<Set<() => void>>,
  startRef: RefObject<number | null>
): void {
  useLayoutEffect(() => {
    const strip = stripRef.current
    const start = startRef.current
    if (strip && start !== null && strip.scrollLeft !== start) {
      notifyTabStripListeners(listenersRef)
    }
  })
}

/** Target scrollLeft to bring unmounted slot `index` into view; null when already visible. */
export function computeUnmountedTabStripRevealScrollLeft(
  scrollLeft: number,
  clientWidth: number,
  index: number,
  slotWidths?: readonly number[],
  gap?: { start: number; left: number }
): number | null {
  const start = gap ? gap.start : 0
  const baseLeft = gap ? gap.left : TAB_STRIP_INSET_PX
  const offset =
    index > start
      ? computeTabStripGapWidthPx(index - start, slotWidths, start) + TAB_STRIP_GAP_PX
      : 0
  const left = baseLeft + offset
  const right = left + (slotWidths?.[index] ?? TAB_STRIP_WINDOW_SLOT_PX)
  if (left < scrollLeft + TAB_STRIP_INSET_PX) {
    return Math.max(0, left - TAB_STRIP_INSET_PX)
  }
  if (right > scrollLeft + clientWidth - TAB_STRIP_INSET_PX) {
    return right + TAB_STRIP_INSET_PX - clientWidth
  }
  return null
}

/** Scroll-space anchor of the spacer covering `index`, if one is mounted. */
function findGapCoveringSlot(
  strip: HTMLElement,
  index: number
): { start: number; left: number } | undefined {
  for (const gap of strip.querySelectorAll<HTMLElement>(':scope > [data-tab-strip-gap]')) {
    const start = Number(gap.dataset.tabStripGapStart)
    if (index >= start && index < Number(gap.dataset.tabStripGapEnd)) {
      return {
        start,
        left:
          gap.getBoundingClientRect().left - strip.getBoundingClientRect().left + strip.scrollLeft
      }
    }
  }
  return undefined
}

/** Scroll the first opened tab a windowed strip hasn't mounted into view by its index; false when none. */
export function revealFirstUnmountedTabStripSlot(
  strip: HTMLElement,
  slotIds: readonly string[],
  openedIds: Iterable<string>,
  slotWidths?: readonly number[]
): boolean {
  if (slotIds.length < TAB_STRIP_WINDOW_MIN_TABS) {
    return false
  }
  // One pass over the order: opened ids can include tabs that already closed again.
  const opened = new Set(openedIds)
  for (let index = 0; index < slotIds.length && opened.size > 0; index++) {
    if (!opened.delete(slotIds[index]) || findTabStripSlot(strip, slotIds[index])) {
      continue
    }
    const nextScrollLeft = computeUnmountedTabStripRevealScrollLeft(
      strip.scrollLeft,
      strip.clientWidth,
      index,
      slotWidths,
      findGapCoveringSlot(strip, index)
    )
    if (nextScrollLeft !== null) {
      strip.scrollLeft = nextScrollLeft
    }
    return true
  }
  return false
}
