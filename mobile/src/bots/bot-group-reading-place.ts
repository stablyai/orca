import { useEffectEvent, useLayoutEffect, useRef, type RefObject } from 'react'
import { Platform, type HostInstance, type ScrollViewInstance } from 'react-native'
import { sleep } from '../../../src/shared/timers/sleep'
import { scrollWritesStopMomentum } from '../session/native-chat/transcript/viewport/mobile-native-chat-scroll-motion'

const REST_MS = 150
/** Earlier posts are asked for this many screens before the reader reaches them. */
const EARLIER_SCREENS = 2

const isElement = (node: unknown): node is HTMLElement => node instanceof HTMLElement

function createReadingPlace(
  scroller: HTMLElement,
  rows: HTMLElement,
  isFollowing: () => boolean,
  onWheel: () => void
) {
  let held: { row: Element; top: number } | null = null
  let touching = false
  let movedAt = 0
  const topOf = (row: Element) =>
    row.getBoundingClientRect().top - scroller.getBoundingClientRect().top
  /** Holds the row across the top of the screen. */
  const note = () => {
    const { children } = rows
    const top = scroller.getBoundingClientRect().top
    let [from, to] = [0, children.length]
    while (from < to) {
      const middle = (from + to) >> 1
      if (children[middle]!.getBoundingClientRect().bottom > top) {
        to = middle
      } else {
        from = middle + 1
      }
    }
    const row = children[from]
    held = row ? { row, top: topOf(row) } : null
  }
  const keep = () => {
    if (isFollowing()) {
      scroller.scrollTop = scroller.scrollHeight
    } else if (held?.row.isConnected) {
      const moved = topOf(held.row) - held.top
      // At once, even if it ends an iPhone's fling: rows that slip away under the reader are worse.
      if (Math.abs(moved) >= 1) {
        scroller.scrollTop += moved
      }
    }
    note()
  }
  const scrolled = () => {
    movedAt = Date.now()
    note()
  }
  const touch = (event: TouchEvent) => {
    touching = event.touches.length > 0
    movedAt = Date.now()
  }
  const touches = ['touchstart', 'touchend', 'touchcancel'] as const
  scroller.addEventListener('scroll', scrolled, { passive: true })
  scroller.addEventListener('wheel', onWheel, { passive: true })
  touches.forEach((type) => scroller.addEventListener(type, touch, { passive: true }))
  // Replies, photos and folds change a row's height without a commit here.
  const resized = new ResizeObserver(keep)
  resized.observe(rows)
  return {
    keep,
    /** A scroll write ends an iPhone's fling, so earlier posts wait for it to stop. */
    atRest: async () => {
      while (
        scrollWritesStopMomentum() &&
        scroller.isConnected &&
        (touching || Date.now() - movedAt < REST_MS)
      ) {
        await sleep(50)
      }
    },
    wantsEarlier: () =>
      scroller.clientHeight > 0 &&
      (scroller.scrollHeight <= scroller.clientHeight ||
        (!isFollowing() && scroller.scrollTop < scroller.clientHeight * EARLIER_SCREENS)),
    stop: () => {
      resized.disconnect()
      scroller.removeEventListener('scroll', scrolled)
      scroller.removeEventListener('wheel', onWheel)
      touches.forEach((type) => scroller.removeEventListener(type, touch))
    }
  }
}

/** Keeps the room where its reader is as rows change: at its end while they follow it, else on the row
 *  at the top of the screen. */
export function useBotGroupReadingPlace(
  scrollRef: RefObject<ScrollViewInstance | null>,
  rowsRef: RefObject<HostInstance | null>,
  isFollowing: () => boolean,
  /** A trackpad or mouse scrolls without a touch. */
  onWheel: () => void
): RefObject<ReturnType<typeof createReadingPlace> | null> {
  const place = useRef<ReturnType<typeof createReadingPlace> | null>(null)
  const wheeled = useEffectEvent(onWheel)
  useLayoutEffect(() => {
    const scroller: unknown = Platform.OS === 'web' ? scrollRef.current?.getScrollableNode() : null
    const rows: unknown = rowsRef.current
    if (Platform.OS !== 'web' || !isElement(scroller) || !isElement(rows)) {
      return
    }
    const own = createReadingPlace(scroller, rows, isFollowing, () => wheeled())
    place.current = own
    return () => {
      own.stop()
      place.current = null
    }
  }, [scrollRef, rowsRef, isFollowing])
  // Each commit, before it paints.
  useLayoutEffect(() => place.current?.keep())
  return place
}
