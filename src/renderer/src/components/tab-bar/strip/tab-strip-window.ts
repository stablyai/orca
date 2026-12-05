import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { findTabStripSlot } from './tab-strip-slot-geometry'

/** Overflowing tabs sit at their 144px minimum (tab-width-rules.ts), so unmounted runs need no measuring. */
export const TAB_STRIP_WINDOW_SLOT_PX = 144
/** Below this every tab renders; at this count the minimum widths alone overflow any pane. */
export const TAB_STRIP_WINDOW_MIN_TABS = 100
// Snap range edges so scrolling re-renders once per block of tabs, not per frame.
const WINDOW_BLOCK = 16

export type TabStripRange = { start: number; end: number }
type TabWidthsMap = Readonly<Record<string, number>>

export type TabStripSegment =
  | { kind: 'tabs'; start: number; end: number }
  | { kind: 'gap'; start: number; end: number; width: number }

function hasCustomTabWidths(widths?: TabWidthsMap): widths is TabWidthsMap {
  return Boolean(widths && Object.keys(widths).length > 0)
}

function unmountedSlotWidth(slotId: string | undefined, widths?: TabWidthsMap): number {
  return (slotId !== undefined ? widths?.[slotId] : undefined) ?? TAB_STRIP_WINDOW_SLOT_PX
}

function unmountedSpanWidth(
  start: number,
  end: number,
  slotIds?: readonly string[],
  widths?: TabWidthsMap
): number {
  if (!slotIds || !hasCustomTabWidths(widths)) {
    return (end - start) * TAB_STRIP_WINDOW_SLOT_PX
  }
  let width = 0
  for (let index = start; index < end; index++) {
    width += unmountedSlotWidth(slotIds[index], widths)
  }
  return width
}

function snapWindowRange(count: number, rawStart: number, rawEnd: number): TabStripRange {
  const start = Math.max(0, Math.floor(rawStart / WINDOW_BLOCK) * WINDOW_BLOCK)
  const end = Math.min(count, Math.ceil(rawEnd / WINDOW_BLOCK) * WINDOW_BLOCK)
  return { start, end: Math.max(end, Math.min(count, start + WINDOW_BLOCK)) }
}

/** Tabs to mount: the viewport plus one viewport each side; null renders every tab. */
export function computeTabStripRange(
  count: number,
  scrollLeft: number,
  viewportWidth: number,
  slotIds?: readonly string[],
  tabWidthsById?: TabWidthsMap
): TabStripRange | null {
  if (count < TAB_STRIP_WINDOW_MIN_TABS) {
    return null
  }
  const clampedScroll = Math.max(0, scrollLeft)
  if (!slotIds || !hasCustomTabWidths(tabWidthsById)) {
    const perView = Math.max(1, Math.ceil(viewportWidth / TAB_STRIP_WINDOW_SLOT_PX))
    const first = Math.floor(clampedScroll / TAB_STRIP_WINDOW_SLOT_PX)
    return snapWindowRange(count, first - perView, first + 2 * perView)
  }
  const effectiveViewport = Math.max(viewportWidth, TAB_STRIP_WINDOW_SLOT_PX)
  const windowLeft = Math.max(0, clampedScroll - effectiveViewport)
  const windowRight = clampedScroll + 2 * effectiveViewport
  let cursor = 0
  let firstIndex = count - 1
  let foundFirst = false
  let lastExclusive = count
  for (let index = 0; index < count; index++) {
    const width = unmountedSlotWidth(slotIds[index], tabWidthsById)
    if (!foundFirst && cursor + width > windowLeft) {
      firstIndex = index
      foundFirst = true
    }
    if (foundFirst && cursor >= windowRight) {
      lastExclusive = index
      break
    }
    cursor += width
  }
  return snapWindowRange(count, firstIndex, Math.max(lastExclusive, firstIndex + 1))
}

/** Mounted runs and the gaps between them; `keptIndices` stay mounted at their own place in the order. */
export function buildTabStripSegments(
  count: number,
  range: TabStripRange | null,
  keptIndices: readonly number[],
  slotIds?: readonly string[],
  tabWidthsById?: TabWidthsMap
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
      const width = unmountedSpanWidth(cursor, from, slotIds, tabWidthsById)
      segments.push({ kind: 'gap', start: cursor, end: from, width })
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
    const width = unmountedSpanWidth(cursor, count, slotIds, tabWidthsById)
    segments.push({ kind: 'gap', start: cursor, end: count, width })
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
      const range = computeTabStripRange(
        count,
        el.scrollLeft,
        el.clientWidth,
        slotIds,
        tabWidthsById
      )
      // Why read focus with the range: the first windowed render must already keep a focused tab (a rename) mounted.
      const focusedSlotId = slotIdOf(el, focusTarget)
      const resizingSlotId =
        el.querySelector<HTMLElement>(':scope > [data-tab-strip-slot][data-tab-resizing]')?.dataset
          .tabStripSlot ?? null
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
      return gapLeft + unmountedSpanWidth(start, index, slotIds, widths)
    }
  }
  return unmountedSpanWidth(0, index, slotIds, widths)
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
    if (left < strip.scrollLeft) {
      strip.scrollLeft = left
    } else if (right > strip.scrollLeft + strip.clientWidth) {
      strip.scrollLeft = Math.min(left, right - strip.clientWidth)
    }
    return true
  }
  return false
}
