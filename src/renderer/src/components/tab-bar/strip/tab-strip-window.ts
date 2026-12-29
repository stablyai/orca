import { useCallback, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { TAB_STRIP_GAP_PX, TAB_STRIP_INSET_PX } from './tab-strip-pill-metrics'
import { findTabStripSlot } from './tab-strip-slot-geometry'
import { useCollapsedTabIds } from './collapsed-tabs'
import {
  TAB_COLLAPSED_AUDIO_WIDTH_PX,
  TAB_COLLAPSED_WIDTH_PX,
  TAB_PILL_MIN_WIDTH_PX
} from './tab-width-rules'
import { BROWSER_TAB_AUDIO_FIELDS, browserTabShowsAudio } from '../browser-tabs/browser-tab-audio'
import { useAppStoreFieldsWhen } from '@/store/use-app-store-keys'
import type { TabBarItem } from '../model/tab-bar-item-model'

/** Below this every tab renders; at this count the minimum widths alone overflow any pane. */
export const TAB_STRIP_WINDOW_MIN_TABS = 100
// Snap range edges so scrolling re-renders once per block of tabs, not per frame.
const WINDOW_BLOCK = 16

/** Where each tab starts in the strip, then where the last one's gap ends. */
export type TabStripSlotOffsets = readonly number[]

/** Overflowing tabs sit at their minimum width (tab-width-rules.ts), so unmounted runs need no measuring. */
function computeTabStripSlotOffsets(
  items: readonly TabBarItem[],
  collapsedIds: ReadonlySet<string>,
  audioTabIds: ReadonlySet<string>
): TabStripSlotOffsets | null {
  if (items.length < TAB_STRIP_WINDOW_MIN_TABS) {
    return null
  }
  let end = 0
  const offsets = [end]
  for (const { id, unifiedTabId } of items) {
    const collapsedWidth =
      TAB_COLLAPSED_WIDTH_PX + (audioTabIds.has(id) ? TAB_COLLAPSED_AUDIO_WIDTH_PX : 0)
    end += collapsedIds.has(unifiedTabId) ? collapsedWidth : TAB_PILL_MIN_WIDTH_PX
    end += TAB_STRIP_GAP_PX
    offsets.push(end)
  }
  return offsets
}

/** Null when every tab renders. Keeps its identity until a width or the tab count changes. */
export function useTabStripSlotOffsets(
  items: readonly TabBarItem[],
  pinnedCount: number
): TabStripSlotOffsets | null {
  const collapsedIds = useCollapsedTabIds()
  // A string, so it stays equal while the same tabs play.
  const audioTabs = useAppStoreFieldsWhen(
    items.length >= TAB_STRIP_WINDOW_MIN_TABS && collapsedIds.size > 0,
    BROWSER_TAB_AUDIO_FIELDS,
    (state) =>
      items
        .filter(({ type, id }) => type === 'browser' && browserTabShowsAudio(state, id))
        .map(({ id }) => id)
        .join('\n'),
    ''
  )
  const next = useMemo(
    () =>
      computeTabStripSlotOffsets(
        items.slice(pinnedCount),
        collapsedIds,
        new Set(audioTabs.split('\n'))
      ),
    [audioTabs, collapsedIds, items, pinnedCount]
  )
  const [offsets, setOffsets] = useState(next)
  const changed =
    offsets?.length !== next?.length || offsets?.some((offset, index) => offset !== next?.[index])
  if (changed) {
    setOffsets(next)
  }
  return changed ? next : offsets
}

/** Width of tabs `start` to `end`; flex gap supplies the two outer gaps. */
function slotRunWidthPx(offsets: TabStripSlotOffsets, start: number, end: number): number {
  return offsets[end] - offsets[start] - TAB_STRIP_GAP_PX
}

export type TabStripRange = { start: number; end: number }

export type TabStripSegment =
  | { kind: 'tabs'; start: number; end: number }
  | { kind: 'gap'; start: number; end: number; widthPx: number }

/** Tabs to mount: the viewport plus one viewport each side; null renders every tab. */
export function computeTabStripRange(
  offsets: TabStripSlotOffsets | null,
  scrollLeft: number,
  viewportWidth: number
): TabStripRange | null {
  if (offsets === null) {
    return null
  }
  const count = offsets.length - 1
  const viewLeft = Math.max(0, scrollLeft - TAB_STRIP_INSET_PX)
  // The tab after the one at `x`; `count` past the last tab.
  const slotAfter = (x: number): number => {
    const index = offsets.findIndex((offset) => offset > x)
    return index === -1 ? count : index
  }
  const first = Math.max(0, slotAfter(viewLeft - viewportWidth) - 1)
  const start = Math.floor(first / WINDOW_BLOCK) * WINDOW_BLOCK
  const end = Math.min(
    count,
    Math.ceil(slotAfter(viewLeft + 2 * viewportWidth) / WINDOW_BLOCK) * WINDOW_BLOCK
  )
  return { start, end: Math.max(end, Math.min(count, start + WINDOW_BLOCK)) }
}

/** Mounted runs and the gaps between them; `keptIndices` stay mounted at their own place in the order. */
export function buildTabStripSegments(
  count: number,
  offsets: TabStripSlotOffsets | null,
  range: TabStripRange | null,
  keptIndices: readonly number[]
): TabStripSegment[] {
  // Why clamp: the range follows scroll in a layout effect, so the render that closes tabs still holds the old one.
  if (range === null || offsets === null) {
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
  const pushGap = (start: number, end: number): void => {
    segments.push({ kind: 'gap', start, end, widthPx: slotRunWidthPx(offsets, start, end) })
  }
  let cursor = 0
  for (const [start, end] of runs) {
    if (end <= cursor) {
      continue
    }
    const from = Math.max(start, cursor)
    if (from > cursor) {
      pushGap(cursor, from)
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
    pushGap(cursor, count)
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
  offsets: TabStripSlotOffsets | null,
  subscribeToStripResize: (listener: () => void) => () => void
): TabStripWindowState {
  const [state, setState] = useState<TabStripWindowState>(() => {
    const range = computeTabStripRange(offsets, 0, 0)
    return range ? { range, focusedSlotId: null } : UNWINDOWED
  })
  useLayoutEffect(() => {
    const el = stripRef.current
    if (!el || offsets === null) {
      setState(UNWINDOWED)
      return
    }
    const update = (focusTarget: EventTarget | null = document.activeElement): void => {
      const range = computeTabStripRange(offsets, el.scrollLeft, el.clientWidth)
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
  }, [offsets, stripRef, subscribeToStripResize])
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

/** Scroll-space left of an unmounted tab, measured from its spacer so wider mounted tabs (a rename) count. */
function unmountedSlotLeft(
  strip: HTMLElement,
  offsets: TabStripSlotOffsets,
  index: number
): number {
  for (const gap of strip.querySelectorAll<HTMLElement>(':scope > [data-tab-strip-gap]')) {
    const start = Number(gap.dataset.tabStripGapStart)
    if (index >= start && index < Number(gap.dataset.tabStripGapEnd)) {
      const gapLeft =
        gap.getBoundingClientRect().left - strip.getBoundingClientRect().left + strip.scrollLeft
      return gapLeft + offsets[index] - offsets[start]
    }
  }
  return TAB_STRIP_INSET_PX + offsets[index]
}

/** Scroll the first opened tab a windowed strip hasn't mounted into view by its index; false when none. */
export function revealFirstUnmountedTabStripSlot(
  strip: HTMLElement,
  slotIds: readonly string[],
  offsets: TabStripSlotOffsets | null,
  openedIds: Iterable<string>
): boolean {
  if (offsets === null) {
    return false
  }
  // One pass over the order: opened ids can include tabs that already closed again.
  const opened = new Set(openedIds)
  for (let index = 0; index < slotIds.length && opened.size > 0; index++) {
    if (!opened.delete(slotIds[index]) || findTabStripSlot(strip, slotIds[index])) {
      continue
    }
    const left = unmountedSlotLeft(strip, offsets, index)
    const right = left + slotRunWidthPx(offsets, index, index + 1)
    if (left < strip.scrollLeft + TAB_STRIP_INSET_PX) {
      strip.scrollLeft = Math.max(0, left - TAB_STRIP_INSET_PX)
    } else if (right > strip.scrollLeft + strip.clientWidth - TAB_STRIP_INSET_PX) {
      strip.scrollLeft = right + TAB_STRIP_INSET_PX - strip.clientWidth
    }
    return true
  }
  return false
}
