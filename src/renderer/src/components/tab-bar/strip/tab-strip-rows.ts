import { useLayoutEffect, type RefObject } from 'react'
import { getTabStripSlots } from './tab-strip-slot-geometry'
import { TAB_STRIP_WINDOW_MIN_TABS } from './tab-strip-window'

const MIN_WRAPPED_PANE_WIDTH_PX = 340
const MAX_TAB_ROWS = 5
const STRIP_SELECTOR = '[data-tab-group-strip-id]'
/** On the pane's header while its tabs wrap; without it the strip is the usual single scrolling row. */
const WRAPPED_ATTRIBUTE = 'data-tabs-wrapped'
/** On the last tab of each full row, which grows to the row's end. */
const ROW_END_ATTRIBUTE = 'data-tab-row-end'

/** The browser breaks the rows; growing a row's last tab never moves a break, so marking them can't loop. */
function readRowEnds(slots: readonly HTMLElement[]): HTMLElement[] {
  const tops = slots.map((slot) => slot.offsetTop)
  return slots.filter((_, index) => index + 1 < tops.length && tops[index + 1] !== tops[index])
}

function markRowEnds(slots: readonly HTMLElement[], rowEnds: readonly HTMLElement[]): void {
  const ends = new Set(rowEnds)
  for (const slot of slots) {
    slot.toggleAttribute(ROW_END_ATTRIBUTE, ends.has(slot))
  }
}

/** Wrap a strip's tabs onto rows, or keep one scrolling row when the pane is narrow or needs too many. */
export function useTabStripRows({
  enabled,
  tabStripRef,
  tabCount,
  subscribeToStripResize,
  onRowsChange
}: {
  enabled: boolean
  tabStripRef: RefObject<HTMLElement | null>
  /** Every tab, mounted or not: a windowed strip can't be measured, so it never wraps. */
  tabCount: number
  subscribeToStripResize: (listener: () => void) => () => void
  onRowsChange?: (rows: number) => void
}): void {
  useLayoutEffect(() => {
    const strip = tabStripRef.current
    const header = strip?.closest<HTMLElement>(STRIP_SELECTOR)
    if (!enabled || !strip || !header) {
      return
    }
    // The sizes that last needed too many rows, so a scrolling strip isn't measured again until they change.
    let tooManyRowsAt: string | null = null
    const layOutRows = (): void => {
      if (header.clientWidth === 0) {
        return
      }
      const slots = getTabStripSlots(strip)
      let rowEnds: HTMLElement[] = []
      if (header.clientWidth < MIN_WRAPPED_PANE_WIDTH_PX || tabCount >= TAB_STRIP_WINDOW_MIN_TABS) {
        header.removeAttribute(WRAPPED_ATTRIBUTE)
      } else {
        const sizes = `${header.clientWidth}:${strip.clientWidth}:${slots.length}`
        if (tooManyRowsAt === sizes) {
          return
        }
        const { scrollLeft } = strip
        // Why always measured wrapped: a count read from the current mode could flip the mode back and forth.
        header.setAttribute(WRAPPED_ATTRIBUTE, '')
        rowEnds = readRowEnds(slots)
        tooManyRowsAt = null
        if (rowEnds.length >= MAX_TAB_ROWS) {
          rowEnds = []
          header.removeAttribute(WRAPPED_ATTRIBUTE)
          strip.scrollLeft = scrollLeft
          tooManyRowsAt = `${header.clientWidth}:${strip.clientWidth}:${slots.length}`
        }
      }
      markRowEnds(slots, rowEnds)
      onRowsChange?.(rowEnds.length + 1)
    }
    layOutRows()
    const unsubscribe = subscribeToStripResize(layOutRows)
    return () => {
      unsubscribe()
      header.removeAttribute(WRAPPED_ATTRIBUTE)
      markRowEnds(getTabStripSlots(strip), [])
    }
  }, [enabled, onRowsChange, subscribeToStripResize, tabCount, tabStripRef])
}

/** Which row a tab is on compared with the row nearest `y`: negative above it, 0 on it, positive below. */
export function compareTabRows(tabs: Iterable<Element>, y: number): (tab: DOMRect) => number {
  let nearestTop = 0
  let nearestDistance = Infinity
  for (const tab of tabs) {
    const { top, bottom, width } = tab.getBoundingClientRect()
    const distance = Math.max(top - y, y - bottom)
    if (width > 0 && distance < nearestDistance) {
      nearestDistance = distance
      nearestTop = top
    }
  }
  return ({ top }) => (Math.abs(top - nearestTop) < 1 ? 0 : top - nearestTop)
}

export function hasWrappedTabRows(strip: Element): boolean {
  return strip.hasAttribute(WRAPPED_ATTRIBUTE)
}
