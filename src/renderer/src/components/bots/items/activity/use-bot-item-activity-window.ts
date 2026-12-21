// An item's Activity drawn only near the reader. Every row keeps its slot in flow; a row not drawn
// stands as a gap of its height (read when it was last drawn, else guessed), so the scroller's own
// follow and reader anchor work as on a plain list. The newest rows, the ask the item waits on, and
// any row the reader touched, focused or selected stay drawn wherever the panel scrolls.
import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'

/** On each row's slot: its Activity key. */
export const BOT_ITEM_ACTIVITY_SLOT_ATTRIBUTE = 'data-bot-item-activity-slot'
/** On a comment's slot: its event id, so a jump finds a comment that isn't drawn. */
export const BOT_ITEM_COMMENT_SLOT_ATTRIBUTE = 'data-bot-item-comment-slot'
/** Sent to a slot to draw its row at once and keep it drawn. */
export const BOT_ITEM_ACTIVITY_DRAW_EVENT = 'bot-item-activity-draw'

/** On the Activity list root so reveals can synchronously expand folded earlier rows. */
export const BOT_ITEM_ACTIVITY_LIST_ATTRIBUTE = 'data-bot-item-activity-list'
/** Sent to the Activity list to expand folded earlier rows synchronously before revealing a target comment. */
export const BOT_ITEM_ACTIVITY_EXPAND_EVENT = 'bot-item-activity-expand'

/** Rows this far past the scroller's edges are drawn ahead of the reader. */
const NEAR_MARGIN = '480px 0px'
/** The newest rows drawn on open, by guessed height: about one pane's worth. */
const TAIL_HEIGHT = 720

export type BotItemActivityWindowRow = {
  key: string
  /** Its height before it has ever been drawn. */
  estimate: number
  /** Drawn wherever the panel scrolls. */
  keep: boolean
}

type Drawn = { near: ReadonlySet<string>; heights: ReadonlyMap<string, number> }

const NOTHING_NEAR: Drawn = { near: new Set(), heights: new Map() }

function scrollerOf(node: HTMLElement): HTMLElement | null {
  for (let parent = node.parentElement; parent; parent = parent.parentElement) {
    const overflow = getComputedStyle(parent).overflowY
    if (overflow === 'auto' || overflow === 'scroll') {
      return parent
    }
  }
  return null
}

function slotKey(target: EventTarget | null): string | null {
  return target instanceof Element
    ? (target
        .closest(`[${BOT_ITEM_ACTIVITY_SLOT_ATTRIBUTE}]`)
        ?.getAttribute(BOT_ITEM_ACTIVITY_SLOT_ATTRIBUTE) ?? null)
    : null
}

function holdsReader(slot: HTMLElement): boolean {
  if (slot.contains(document.activeElement)) {
    return true
  }
  const selection = document.getSelection()
  return Boolean(selection && !selection.isCollapsed && selection.containsNode(slot, true))
}

export type BotItemActivityWindowOptions = {
  /** Keeps the initial target region drawn when opening away from the tail. */
  initialAnchorIndex?: number
  /** Called after windowed slots commit so a following scroller can recover from transient child shrink-clamps. */
  onWindowDrawn?: () => void
}

export function useBotItemActivityWindow(
  rows: readonly BotItemActivityWindowRow[],
  options?: BotItemActivityWindowOptions
): {
  listRef: React.RefObject<HTMLDivElement | null>
  isDrawn: (row: BotItemActivityWindowRow, index: number) => boolean
  gapHeight: (row: BotItemActivityWindowRow) => number
  /** A press, key or click in a row keeps it drawn: what it opened or picked is never lost to a scroll. */
  keepTouched: (event: React.SyntheticEvent) => void
} {
  const initialAnchorIndex = options?.initialAnchorIndex
  const onWindowDrawn = options?.onWindowDrawn
  const listRef = useRef<HTMLDivElement | null>(null)
  const [drawn, setDrawn] = useState(NOTHING_NEAR)
  const touched = useRef(new Set<string>())
  // No scroller of its own (the list alone on a page): every row is drawn.
  const [unscrolled, setUnscrolled] = useState(false)
  let tail = rows.length
  for (let left = TAIL_HEIGHT; tail > 0 && left > 0;) {
    tail -= 1
    left -= rows[tail]!.estimate
  }
  const anchorStart =
    initialAnchorIndex !== undefined && initialAnchorIndex >= 0 && initialAnchorIndex < rows.length
      ? initialAnchorIndex
      : null
  let anchorEnd = anchorStart ?? 0
  if (anchorStart !== null) {
    for (let left = TAIL_HEIGHT; anchorEnd < rows.length && left > 0; anchorEnd += 1) {
      left -= rows[anchorEnd]!.estimate
    }
  }
  // A short Activity, or no observer (tests): a plain list.
  const windowed = tail > 0 && !unscrolled && typeof IntersectionObserver !== 'undefined'
  const order = rows.map((row) => row.key).join('\n')

  useLayoutEffect(() => {
    const list = listRef.current
    if (!windowed || !list) {
      return
    }
    const scroller = scrollerOf(list)
    if (!scroller) {
      setUnscrolled(true)
      return
    }
    const observer = new IntersectionObserver(
      (entries) => {
        const seen = entries.flatMap((entry) => {
          const slot = entry.target
          const key = slot.getAttribute(BOT_ITEM_ACTIVITY_SLOT_ATTRIBUTE)
          // A hidden pane reports every row gone at no height: nothing to learn from it.
          return key === null || !(slot instanceof HTMLElement) || slot.offsetHeight === 0
            ? []
            : {
                key,
                height: slot.offsetHeight,
                near: entry.isIntersecting || touched.current.has(key) || holdsReader(slot)
              }
        })
        setDrawn((prev) => {
          const near = new Set(prev.near)
          const heights = new Map(prev.heights)
          let changed = false
          for (const row of seen) {
            if (row.near !== near.has(row.key)) {
              changed = true
              if (row.near) {
                near.add(row.key)
              } else {
                near.delete(row.key)
                heights.set(row.key, row.height)
              }
            }
          }
          return changed ? { near, heights } : prev
        })
      },
      { root: scroller, rootMargin: NEAR_MARGIN }
    )
    for (const slot of list.querySelectorAll(`:scope > [${BOT_ITEM_ACTIVITY_SLOT_ATTRIBUTE}]`)) {
      observer.observe(slot)
    }
    const draw = (event: Event): void => {
      const key = slotKey(event.target)
      if (key === null) {
        return
      }
      touched.current.add(key)
      // At once: the caller scrolls to and focuses the row next.
      flushSync(() =>
        setDrawn((prev) =>
          prev.near.has(key) ? prev : { ...prev, near: new Set(prev.near).add(key) }
        )
      )
    }
    list.addEventListener(BOT_ITEM_ACTIVITY_DRAW_EVENT, draw)
    return () => {
      observer.disconnect()
      list.removeEventListener(BOT_ITEM_ACTIVITY_DRAW_EVENT, draw)
    }
  }, [windowed, order])

  useLayoutEffect(() => {
    if (drawn !== NOTHING_NEAR) {
      onWindowDrawn?.()
    }
  }, [drawn, onWindowDrawn])

  const keepTouched = useCallback((event: React.SyntheticEvent) => {
    const key = slotKey(event.target)
    if (key !== null) {
      touched.current.add(key)
    }
  }, [])

  return {
    listRef,
    isDrawn: (row, index) =>
      !windowed ||
      index >= tail ||
      (anchorStart !== null && index >= anchorStart && index < anchorEnd) ||
      row.keep ||
      drawn.near.has(row.key),
    gapHeight: (row) => drawn.heights.get(row.key) ?? row.estimate,
    keepTouched
  }
}
