import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { BotGroupTimelineElements } from './bot-group-timeline-elements'
import type { BotGroupRoomViewport } from './use-bot-transcript-follow'
import {
  botGroupReadingRow,
  botGroupTimelinePrefix,
  botGroupTimelineRange,
  createBotGroupLayoutAnchor,
  type MeasuredBotGroupRow
} from './bot-group-timeline-layout'

const ESTIMATED_ROW_HEIGHT = 220
const INITIAL_GAP = 24

function geometry(scroller: HTMLElement) {
  const rect = scroller.getBoundingClientRect()
  return {
    top: rect.top,
    bottom: rect.bottom,
    scrollTop: scroller.scrollTop,
    maxScrollTop: Math.max(0, scroller.scrollHeight - scroller.clientHeight),
    scale: scroller.offsetHeight > 0 ? rect.height / scroller.offsetHeight || 1 : 1
  }
}

function drawnRows(elements: BotGroupTimelineElements, column: HTMLElement) {
  return elements.in(column).map(({ key, element }) => {
    const rect = element.getBoundingClientRect()
    return {
      key,
      top: rect.top,
      bottom: rect.bottom,
      hidden: rect.width === 0 && rect.height === 0 && element.getClientRects().length === 0
    }
  })
}

type DrawSnapshot = {
  offset: number
  height: number
  following: boolean
  gap: number
  sizes: ReadonlyMap<string, number | null>
  readingKey: string | undefined
  anchorKey: string | undefined
  navigationKey: string | undefined
}

const INITIAL_DRAW: DrawSnapshot = {
  offset: 0,
  height: 560,
  following: true,
  gap: INITIAL_GAP,
  sizes: new Map(),
  readingKey: undefined,
  anchorKey: undefined,
  navigationKey: undefined
}

function rangeFor(
  draw: DrawSnapshot,
  prefix: readonly number[],
  indexes: ReadonlyMap<string, number>,
  pins: ReadonlySet<string>,
  complete: boolean
) {
  const pinIndexes: number[] = []
  const pin = (key: string | undefined) => {
    const index = key === undefined ? undefined : indexes.get(key)
    if (index !== undefined) {
      pinIndexes.push(index)
    }
  }
  pins.forEach(pin)
  pin(draw.navigationKey)
  if (!draw.following) {
    pin(draw.anchorKey ?? draw.readingKey)
  }
  return botGroupTimelineRange({
    prefix,
    top: draw.offset,
    height: draw.height,
    following: draw.following,
    complete,
    pins: pinIndexes
  })
}

export function useBotGroupTimelineWindow({
  keys,
  complete,
  pins,
  viewport,
  elements
}: {
  keys: readonly string[]
  complete: boolean
  pins: ReadonlySet<string>
  viewport: BotGroupRoomViewport
  elements: BotGroupTimelineElements
}) {
  const startSpacer = useRef<HTMLDivElement>(null)
  const endSpacer = useRef<HTMLDivElement>(null)
  const [anchor] = useState(createBotGroupLayoutAnchor)
  const [draw, setDraw] = useState(INITIAL_DRAW)
  const published = useRef(INITIAL_DRAW)
  const navigationKey = useRef<string>(undefined)
  const last = useRef<{ viewport: ReturnType<typeof geometry>; row: MeasuredBotGroupRow } | null>(
    null
  )
  const committed = useRef<{ keys: readonly string[]; complete: boolean } | null>(null)
  const indexes = useMemo(() => new Map(keys.map((key, index) => [key, index])), [keys])
  const { gap, sizes } = draw
  const prefix = useMemo(
    () => botGroupTimelinePrefix(keys, sizes, gap, ESTIMATED_ROW_HEIGHT),
    [keys, sizes, gap]
  )
  const { start, end } = rangeFor(draw, prefix, indexes, pins, complete)

  const publish = (next: DrawSnapshot) => {
    published.current = next
    setDraw(next)
  }
  const cancelCorrection = () => {
    anchor.navigate()
    last.current = null
  }
  const holdReadingRow = () => {
    const s = viewport.scroller()
    const content = viewport.column()
    if (viewport.isFollowingEnd() || !s || !content) {
      return
    }
    const anchorKey = anchor.capture(geometry(s), drawnRows(elements, content))?.key
    if (anchorKey !== published.current.anchorKey) {
      publish({ ...published.current, anchorKey })
    }
  }

  useLayoutEffect(() => {
    const s = viewport.scroller()
    const content = viewport.column()
    if (!s || !content || s.clientHeight === 0) {
      return
    }
    if (viewport.isFollowingEnd()) {
      cancelCorrection()
      viewport.pinFollowingEnd()
    } else {
      const lastCommit = committed.current
      if ((lastCommit?.keys !== keys || lastCommit.complete !== complete) && last.current) {
        anchor.capture(last.current.viewport, [last.current.row])
      }
      const held = anchor.pending()
      const current = held
        ? drawnRows(elements, content).find((row) => row.key === held.key)
        : undefined
      anchor.restore(held, geometry(s), current, viewport.correctReader)
    }
    committed.current = { keys, complete }

    const sync = (layoutMayHaveChanged: boolean) => {
      const g = geometry(s)
      const rows = drawnRows(elements, content)
      const first = rows.find((row) => !row.hidden)
      const firstTop =
        startSpacer.current?.getBoundingClientRect().top ??
        first?.top ??
        endSpacer.current?.getBoundingClientRect().top
      const origin = firstTop === undefined ? 0 : g.scrollTop + (firstTop - g.top) / g.scale
      const prior = published.current
      let measured: Map<string, number | null> | null = null
      let rowGap = prior.gap
      const following = viewport.isFollowingEnd()
      if (layoutMayHaveChanged) {
        for (const row of rows) {
          const height = row.hidden ? null : (row.bottom - row.top) / g.scale
          const previousHeight = prior.sizes.get(row.key)
          if (
            height === null
              ? previousHeight !== null
              : previousHeight == null || Math.abs(previousHeight - height) > 0.01
          ) {
            if (measured === null) {
              measured = new Map(prior.sizes)
            }
            measured.set(row.key, height)
          }
        }
        const second = rows.find((row) => !row.hidden && row !== first)
        if (first && second) {
          rowGap = Math.max(0, (second.top - first.bottom) / g.scale)
        }
      }
      const layoutChanged = measured !== null || Math.abs(rowGap - prior.gap) > 0.01
      if (layoutChanged && !following && last.current) {
        anchor.capture(last.current.viewport, [last.current.row])
      }
      const reading = following ? undefined : botGroupReadingRow(g, rows)
      last.current = reading ? { viewport: g, row: reading } : null

      const next = {
        offset: g.scrollTop - origin,
        height: s.clientHeight,
        following,
        gap: layoutChanged ? rowGap : prior.gap,
        sizes: measured ?? prior.sizes,
        readingKey: reading?.key,
        anchorKey: anchor.pending()?.key,
        navigationKey: navigationKey.current
      }
      const nextRange = rangeFor(next, prefix, indexes, pins, complete)
      if (
        layoutChanged ||
        next.height !== prior.height ||
        next.following !== prior.following ||
        next.anchorKey !== prior.anchorKey ||
        next.readingKey !== prior.readingKey ||
        next.navigationKey !== prior.navigationKey ||
        nextRange.start !== start ||
        nextRange.end !== end
      ) {
        publish(next)
      }
    }

    sync(true)
    const stopUpdates = viewport.observe((update) => {
      if (update.kind === 'navigation') {
        cancelCorrection()
        navigationKey.current = elements.key(update.target ?? null)
      }
      sync(false)
    })
    const onScroll = (event: Event) => {
      if (event.isTrusted && !viewport.wroteScroll(event)) {
        navigationKey.current = undefined
        cancelCorrection()
      }
      sync(false)
    }
    const onWheel = (event: WheelEvent) => {
      if (event.isTrusted && !event.ctrlKey && event.deltaY !== 0) {
        cancelCorrection()
      }
    }
    const onTouchMove = (event: TouchEvent) => {
      if (event.isTrusted) {
        cancelCorrection()
      }
    }
    s.addEventListener('scroll', onScroll)
    s.addEventListener('wheel', onWheel, { capture: true, passive: true })
    s.addEventListener('touchmove', onTouchMove, { capture: true, passive: true })
    const observer =
      typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => sync(true))
    observer?.observe(s)
    for (const { element } of elements.in(content)) {
      observer?.observe(element)
    }
    return () => {
      stopUpdates()
      observer?.disconnect()
      s.removeEventListener('scroll', onScroll)
      s.removeEventListener('wheel', onWheel, true)
      s.removeEventListener('touchmove', onTouchMove, true)
    }
  })

  const before = prefix[start]!
  const after = prefix[keys.length]! - prefix[end]!
  const lastKey = keys.at(-1)
  return {
    range: {
      start,
      end,
      before: before > 0 ? Math.max(0, before - gap) : undefined,
      after: after > 0 ? Math.max(0, after - gap) : undefined,
      omittedHiddenTail: end < keys.length && lastKey !== undefined && sizes.get(lastKey) === null
    },
    startSpacer,
    endSpacer,
    holdReadingRow,
    cancelCorrection
  }
}
