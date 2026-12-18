import { useCallback, useEffect, useLayoutEffect, useRef, type RefObject } from 'react'
import type { NativeScrollEvent, NativeSyntheticEvent } from 'react-native'
import {
  useMobileNativeChatPreviousAlign,
  type MobileNativeChatPreviousAlign
} from '../use-mobile-native-chat-previous-align'
import type { MobileNativeChatScrollNode } from './mobile-native-chat-reading-place'
import { scrollWritesStopMomentum } from './mobile-native-chat-scroll-motion'
import {
  observeMobileNativeChatResize,
  syncViewportWidth,
  trackScrollMotion,
  type RowHeightsState,
  type ScrollMotion
} from './mobile-native-chat-windowing'
import {
  connectMobileNativeChatScrollContact,
  type MobileNativeChatScrollEventTarget
} from './mobile-native-chat-scroll-gesture'
import type { MobileNativeChatDrawn } from './use-mobile-native-chat-place-keeper'

type ListeningScroller = MobileNativeChatScrollNode & MobileNativeChatScrollEventTarget

type Latest = {
  readonly current: {
    first: number
    keys: readonly string[]
    indexOf: ReadonlyMap<string, number>
    n: number
    last: number
    rowKeys: { scope: string }
    rowHeights: RowHeightsState
  }
}

type ScrollNode = {
  getScrollableNode?: () => unknown
  getInnerViewNode?: () => unknown
}

/** Page-list scroll, resize, and touch handling, including a previous-message jump. */
export function useMobileNativeChatPageMotion<S extends ListeningScroller>(args: {
  scroller: () => S | null
  write: (s: S, to: number) => void
  notePlace: (s: S) => void
  keepPlace: (s: S, force?: boolean) => boolean
  latest: Latest
  setDrawn: (drawn: MobileNativeChatDrawn) => void
  keys: readonly string[]
  first: number
  bottomSpacerHeight: number
  scrollMotion: { readonly current: ScrollMotion }
  redraw: () => void
  resting: () => boolean
  drawAndFetch: (s: S, freshTail?: boolean, fromLayout?: boolean) => void
  roots?: { restoreAll: () => void; observeWith: (observer: ResizeObserver | null) => void }
  scroll: RefObject<ScrollNode | null>
  hold: () => void
  unhold: () => void
  onScroll: (event: NativeSyntheticEvent<NativeScrollEvent>) => void
  onEndDistance: (fromEnd: number, byReader: boolean) => void
  isFollowing: () => boolean
  own: { current: number | null }
  readerScrolledAt: { current: number }
  touching: { current: boolean }
  onContactEnd: () => void
}): {
  align: MobileNativeChatPreviousAlign<S>
  scrolled: (event: NativeSyntheticEvent<NativeScrollEvent>) => void
} {
  const {
    scroller,
    write,
    notePlace,
    keepPlace,
    latest,
    setDrawn,
    keys,
    first,
    bottomSpacerHeight,
    scrollMotion,
    redraw,
    resting,
    drawAndFetch,
    roots,
    scroll,
    hold,
    unhold,
    onScroll,
    onEndDistance,
    isFollowing,
    own,
    readerScrolledAt,
    touching,
    onContactEnd
  } = args
  const align = useMobileNativeChatPreviousAlign({
    scroller,
    write,
    notePlace,
    latest,
    revealUndrawn: (index) => {
      const { keys: drawnKeys, n, rowKeys: keysNow } = latest.current
      const firstKey = drawnKeys[index]
      if (firstKey !== undefined) {
        setDrawn({ scope: keysNow.scope, firstKey, count: n - index })
      }
    }
  })

  const drawnBounds = useRef<{ h?: string; s: number }>({ s: bottomSpacerHeight })
  useLayoutEffect(() => {
    const s = scroller()
    if (!s) {
      return
    }
    // Chromium keeps a touch scroll's offset from the top, so rows drawn or cut above would carry the reader with them; a write hands the scroll the end-anchored offset.
    // Skip place restoration while a previous-message jump is easing, or it pulls back to the old line.
    if (!align.aligning.current && keys[first] !== drawnBounds.current.h) {
      drawnBounds.current.h = keys[first]
      if (!resting() && !scrollWritesStopMomentum()) {
        const top = s.scrollTop
        s.scrollTop = top - 1
        write(s, top)
      }
    }
    const tailMounted = bottomSpacerHeight < drawnBounds.current.s
    drawnBounds.current.s = bottomSpacerHeight
    const freshTail = align.aligning.current
      ? false
      : keepPlace(s, tailMounted && !scrollWritesStopMomentum())
    drawAndFetch(s, freshTail, true)
    align.finishPendingAlign(s)
  })

  // Content and viewport resizes (e.g. the composer growing) bypass commits; restore nested scroll boxes first.
  useEffect(() => {
    const s = scroller()
    if (!s) {
      return
    }
    return observeMobileNativeChatResize(
      scroll.current?.getScrollableNode?.(),
      scroll.current?.getInnerViewNode?.(),
      roots,
      (width) => syncViewportWidth(scrollMotion.current, width, latest.current, redraw),
      () => {
        const freshTail = align.aligning.current ? false : keepPlace(s)
        drawAndFetch(s, freshTail)
        align.finishPendingAlign(s)
      }
    )
  }, [scroller, roots, keepPlace, drawAndFetch, scroll, scrollMotion, redraw, latest])

  useEffect(() => {
    const s = scroller()
    if (!s) {
      return
    }
    // A release that hands over to a fling comes right after a scroll, which still counts.
    const down = () => {
      align.cancelAlign()
      touching.current = true
      hold()
    }
    const up = () => {
      touching.current = false
      onContactEnd()
    }
    // Reuse contact tracking so a touch pointercancel during native panning is not a lift.
    const contact = connectMobileNativeChatScrollContact(s, down, up, { capture: true })
    return () => {
      contact.dispose()
      touching.current = false
    }
  }, [align.cancelAlign, scroller, hold, touching, onContactEnd])

  const scrolled = useCallback(
    (event: NativeSyntheticEvent<NativeScrollEvent>) => {
      onScroll(event)
      const s = scroller()
      if (!s) {
        return
      }
      // The jump's own frames and the momentum stop are not the reader taking over.
      const byReader =
        !align.aligning.current &&
        (own.current === null || Math.abs(s.scrollTop - own.current) >= 1)
      // RN Web repeats the last scroll event 100 ms after scrolling stops; keep our write so that repeat is ours too.
      if (byReader) {
        own.current = null
        readerScrolledAt.current = Date.now()
      }
      trackScrollMotion(scrollMotion.current, s.scrollTop, byReader)
      onEndDistance(Math.max(0, -s.scrollTop), byReader)
      if (isFollowing() && !touching.current) {
        unhold()
      } else if (byReader) {
        hold()
      }
      if (byReader) {
        notePlace(s)
      }
      drawAndFetch(s)
    },
    [
      onScroll,
      scroller,
      onEndDistance,
      isFollowing,
      hold,
      unhold,
      notePlace,
      drawAndFetch,
      align.aligning,
      own,
      readerScrolledAt,
      touching
    ]
  )

  return { align, scrolled }
}
