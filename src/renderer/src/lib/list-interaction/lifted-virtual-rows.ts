import { useLayoutEffect, useRef } from 'react'
import type { Virtualizer } from '@tanstack/react-virtual'
import { forceLayoutReflow } from '@/lib/overlay-interaction/force-layout-reflow'

/** Rows a drag has picked up, by row key, and the space each one still leaves behind. */
export type LiftedRows = ReadonlyMap<string, number>
export const NO_LIFTED_ROWS: LiftedRows = new Map()

const LIFTED_KEY_PREFIX = 'lifted:'

/** A lifted row measures under a second key, so its own size is still known when it comes back. */
export function getLiftableRowKey(key: string, lifted: LiftedRows): string {
  return lifted.has(key) ? `${LIFTED_KEY_PREFIX}${key}` : key
}

export function isLiftedRowKey(key: unknown): boolean {
  return typeof key === 'string' && key.startsWith(LIFTED_KEY_PREFIX)
}

/** Scroll offset that keeps the first row on screen where it was as rows leave or return above it. */
export function getLiftedScrollTop(args: {
  before: LiftedRows
  after: LiftedRows
  count: number
  getRowKey: (index: number) => string
  /** A row's own size, lifted or not. */
  getRowSize: (index: number) => number
  scrollTop: number
  /** How far the first row sits below the top of the scrolled content. */
  inset: number
}): number {
  let was = args.inset
  let now = args.inset
  for (let index = 0; index < args.count; index += 1) {
    const key = args.getRowKey(index)
    const size = args.getRowSize(index)
    const wasSize = args.before.get(key) ?? size
    if (!args.before.has(key) && !args.after.has(key) && was + wasSize > args.scrollTop) {
      return args.scrollTop + now - was
    }
    was += wasSize
    now += args.after.get(key) ?? size
  }
  return args.scrollTop
}

/** Rows leave and return at once, without the rows on screen jumping. */
export function useLiftedRowsScroll<TItem extends Element>(args: {
  lifted: LiftedRows
  virtualizer: Virtualizer<HTMLDivElement, TItem>
  getContent: () => HTMLElement | null
  getRowKey: (index: number) => string
  estimateSize: (index: number) => number
  onScroll?: (scroller: HTMLElement, scrollTop: number) => void
  onScrolled?: (scroller: HTMLElement) => void
}): void {
  const { lifted } = args
  const latest = useRef(args)
  const shown = useRef(lifted)
  useLayoutEffect(() => {
    latest.current = args
  })
  useLayoutEffect(() => {
    const before = shown.current
    shown.current = lifted
    const { virtualizer, getContent, getRowKey, estimateSize, onScroll, onScrolled } =
      latest.current
    const scroller = virtualizer.scrollElement
    const content = getContent()
    if (before === lifted || !scroller || !content) {
      return
    }
    const scrollTop = getLiftedScrollTop({
      before,
      after: lifted,
      count: virtualizer.options.count,
      getRowKey,
      getRowSize: (index) => virtualizer.itemSizeCache.get(getRowKey(index)) ?? estimateSize(index),
      // The browser may already have clamped the live offset to the shorter list.
      scrollTop: virtualizer.scrollOffset ?? scroller.scrollTop,
      inset:
        content.getBoundingClientRect().top -
        scroller.getBoundingClientRect().top +
        scroller.scrollTop
    })
    content.style.minHeight = ''
    // Jump, rather than slide, to the new slots.
    content.dataset.rowsLifting = ''
    forceLayoutReflow(content)
    delete content.dataset.rowsLifting
    if (Math.abs(scroller.scrollTop - scrollTop) < 1) {
      return
    }
    onScroll?.(scroller, scrollTop)
    scroller.scrollTop = scrollTop
    const short = scrollTop - scroller.scrollTop
    if (short >= 1) {
      content.style.minHeight = `${content.offsetHeight + short}px`
      scroller.scrollTop = scrollTop
    }
    onScrolled?.(scroller)
  }, [lifted])
}
