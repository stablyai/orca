import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { TAB_STRIP_INSET_PX } from './tab-strip-pill-metrics'
import { findTabStripSlot } from './tab-strip-slot-geometry'
import {
  buildTabStripSegments,
  computeTabStripGapWidthPx,
  computeTabStripRange,
  TAB_STRIP_WINDOW_MIN_TABS,
  TAB_STRIP_WINDOW_SLOT_PX,
  unmountedSlotWidth,
  unmountedSpanStride,
  type LiveSlotWidth,
  type TabStripRange,
  type TabStripSegment,
  type TabWidthsMap
} from './tab-strip-window-geometry'

export {
  buildTabStripSegments,
  computeTabStripGapWidthPx,
  computeTabStripRange,
  TAB_STRIP_WINDOW_MIN_TABS,
  TAB_STRIP_WINDOW_SLOT_PX
}
export type { LiveSlotWidth, TabStripRange, TabStripSegment }

function sameRange(a: TabStripRange | null, b: TabStripRange | null): boolean {
  return a === b || (a !== null && b !== null && a.start === b.start && a.end === b.end)
}

function slotIdOf(strip: HTMLElement, target: EventTarget | null): string | null {
  const slot =
    target instanceof Element ? target.closest<HTMLElement>('[data-tab-strip-slot]') : null
  return slot && strip.contains(slot) ? (slot.dataset.tabStripSlot ?? null) : null
}

/** Reads the resizing slot's id and live DOM width during a drag without persisting pointer moves. */
export function readResizingTabStripSlot(
  strip: HTMLElement
): { id: string; width: number | null } | null {
  const slot = strip.querySelector<HTMLElement>(':scope > [data-tab-strip-slot][data-tab-resizing]')
  const id = slot?.dataset.tabStripSlot
  if (!slot || !id) {
    return null
  }
  const inlineWidth = slot.style.width.endsWith('px')
    ? Number.parseFloat(slot.style.width)
    : Number.NaN
  const width =
    Number.isFinite(inlineWidth) && inlineWidth > 0
      ? inlineWidth
      : slot.getBoundingClientRect().width
  return { id, width: Number.isFinite(width) && width > 0 ? width : null }
}

export type TabStripWindowState = {
  range: TabStripRange | null
  /** The slot holding focus (rename input, keyboard focus), kept mounted so scrolling never drops it. */
  focusedSlotId: string | null
  /** The slot currently being dragged by its resize grip, kept mounted across scroll updates. */
  resizingSlotId: string | null
}

const UNWINDOWED: TabStripWindowState = { range: null, focusedSlotId: null, resizingSlotId: null }

/** Follow the strip's scroll, size and focus; re-renders only when the range moves a block or focus changes slot. */
export function useTabStripWindowState(
  stripRef: RefObject<HTMLElement | null>,
  slotIds: readonly string[],
  tabWidthsById: TabWidthsMap,
  subscribeToStripResize: (listener: () => void) => () => void
): TabStripWindowState {
  const count = slotIds.length
  const [state, setState] = useState<TabStripWindowState>(() => {
    const range = computeTabStripRange(count, 0, 0, slotIds, tabWidthsById)
    return range ? { range, focusedSlotId: null, resizingSlotId: null } : UNWINDOWED
  })
  useLayoutEffect(() => {
    const el = stripRef.current
    if (!el || count < TAB_STRIP_WINDOW_MIN_TABS) {
      setState(UNWINDOWED)
      return
    }
    const update = (focusTarget: EventTarget | null = document.activeElement): void => {
      const resizingSlot = readResizingTabStripSlot(el)
      const resizingSlotId = resizingSlot?.id ?? null
      const liveSlotWidth =
        resizingSlot && resizingSlot.width !== null
          ? { id: resizingSlot.id, width: resizingSlot.width }
          : null
      const range = computeTabStripRange(
        count,
        el.scrollLeft,
        el.clientWidth,
        slotIds,
        tabWidthsById,
        liveSlotWidth
      )
      // Why read focus with the range: the first windowed render must already keep a focused tab (a rename) mounted.
      const focusedSlotId = slotIdOf(el, focusTarget)
      setState((previous) =>
        sameRange(previous.range, range) &&
        previous.focusedSlotId === focusedSlotId &&
        previous.resizingSlotId === resizingSlotId
          ? previous
          : { range, focusedSlotId, resizingSlotId }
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
  }, [count, slotIds, stripRef, subscribeToStripResize, tabWidthsById])
  return state
}

export function notifyTabStripListeners(listenersRef: RefObject<Set<() => void>>): void {
  for (const listener of listenersRef.current) {
    listener()
  }
}

/** Call before the strip owner's scrolling effects: the strip's offset before this commit's own scrolls. */
export function useTabStripCommitStartScroll(
  stripRef: RefObject<HTMLElement | null>
): RefObject<number | null> {
  const startRef = useRef<number | null>(null)
  useLayoutEffect(() => {
    startRef.current = stripRef.current?.scrollLeft ?? null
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

/** Scroll-space left of an unmounted tab, measured from its spacer so wider mounted tabs (a rename) count. */
function unmountedSlotLeft(
  strip: HTMLElement,
  index: number,
  slotIds?: readonly string[],
  widths?: TabWidthsMap
): number {
  for (const gap of strip.querySelectorAll<HTMLElement>(':scope > [data-tab-strip-gap]')) {
    const start = Number(gap.dataset.tabStripGapStart)
    if (index >= start && index < Number(gap.dataset.tabStripGapEnd)) {
      const gapLeft =
        gap.getBoundingClientRect().left - strip.getBoundingClientRect().left + strip.scrollLeft
      return gapLeft + unmountedSpanStride(start, index, slotIds, widths)
    }
  }
  return TAB_STRIP_INSET_PX + unmountedSpanStride(0, index, slotIds, widths)
}

/** Scroll the first opened tab a windowed strip hasn't mounted into view by its index; false when none. */
export function revealFirstUnmountedTabStripSlot(
  strip: HTMLElement,
  slotIds: readonly string[],
  openedIds: Iterable<string>,
  tabWidthsById?: TabWidthsMap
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
    const left = unmountedSlotLeft(strip, index, slotIds, tabWidthsById)
    const right = left + unmountedSlotWidth(slotIds[index], tabWidthsById)
    if (left < strip.scrollLeft + TAB_STRIP_INSET_PX) {
      strip.scrollLeft = Math.max(0, left - TAB_STRIP_INSET_PX)
    } else if (right > strip.scrollLeft + strip.clientWidth - TAB_STRIP_INSET_PX) {
      strip.scrollLeft = Math.min(
        Math.max(0, left - TAB_STRIP_INSET_PX),
        right + TAB_STRIP_INSET_PX - strip.clientWidth
      )
    }
    return true
  }
  return false
}
