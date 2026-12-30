import { useCallback, useContext, useLayoutEffect, useRef, useState } from 'react'
import { createProgrammaticScrollMarks } from '@/lib/list-interaction/virtualized-scrolling/programmatic-scroll-marks'
import { setWithLRU } from '@/lib/editor/view-state/editor-view-state-cache'
import {
  distanceFromBottom,
  geometryOf,
  nextFollowingEnd,
  readerGestureLeavesEnd,
  type ScrollGeometry
} from '../../viewport/scroll/native-chat-autoscroll'
import {
  MAX_NATIVE_CHAT_DISCLOSURES,
  NativeChatDisclosureContext
} from '../disclosure/native-chat-disclosure-store'

export type NativeChatReasoningTailFollow = {
  scrollerRef: React.RefObject<HTMLDivElement | null>
  contentRef: React.RefObject<HTMLDivElement | null>
  onScroll: (event: React.UIEvent<HTMLDivElement>) => void
  onWheel: (event: React.WheelEvent<HTMLDivElement>) => void
}

/** Keep a growing box on its newest line until the reader scrolls up; scrolling back to the end resumes. */
export function useNativeChatReasoningTailFollow(
  rowKey: string | undefined,
  growing: boolean
): NativeChatReasoningTailFollow {
  const memory = useContext(NativeChatDisclosureContext)?.reasoningScroll
  const scrollerRef = useRef<HTMLDivElement | null>(null)
  const contentRef = useRef<HTMLDivElement | null>(null)
  const [marks] = useState(createProgrammaticScrollMarks)
  // The live line and the finished row are separate boxes; the finished one lands where the reader left.
  const [remembered] = useState(() => (rowKey === undefined ? undefined : memory?.get(rowKey)))
  const followsEndRef = useRef(remembered?.followsEnd ?? growing)
  const previousGeometryRef = useRef<ScrollGeometry | null>(null)

  const moveTo = useCallback(
    (scroller: HTMLElement, target: number) => {
      if (Math.abs(target - scroller.scrollTop) >= 1) {
        marks.mark(target)
        scroller.scrollTop = target
      }
      previousGeometryRef.current = geometryOf(scroller)
    },
    [marks]
  )

  const pinToEnd = useCallback(() => {
    const scroller = scrollerRef.current
    if (scroller && followsEndRef.current) {
      moveTo(scroller, scroller.scrollHeight - scroller.clientHeight)
    }
  }, [moveTo])

  useLayoutEffect(() => {
    const scroller = scrollerRef.current
    const content = contentRef.current
    if (!scroller || !content) {
      return
    }
    if (!followsEndRef.current && remembered) {
      moveTo(scroller, remembered.scrollTop)
    }
    pinToEnd()
    if (typeof ResizeObserver === 'undefined') {
      return
    }
    // The box's own height animates on open; the content grows as reasoning streams in.
    const observer = new ResizeObserver(pinToEnd)
    observer.observe(scroller)
    observer.observe(content)
    return () => observer.disconnect()
  }, [moveTo, pinToEnd, remembered])

  const onScroll = useCallback(
    (event: React.UIEvent<HTMLDivElement>) => {
      const geometry = geometryOf(event.currentTarget)
      const previous = previousGeometryRef.current
      const following = nextFollowingEnd({
        following: followsEndRef.current,
        programmatic: marks.consume(
          event.nativeEvent,
          geometry.scrollTop,
          Math.max(0, geometry.scrollHeight - geometry.clientHeight)
        ),
        geometry,
        previous,
        previousDistanceFromEnd: previous ? distanceFromBottom(previous) : Number.POSITIVE_INFINITY,
        settling: false
      })
      // A finished box may keep a follow it was handed, but reaching its end must not start one.
      followsEndRef.current = following && (growing || followsEndRef.current)
      previousGeometryRef.current = geometry
      if (memory && rowKey !== undefined) {
        setWithLRU(
          memory,
          rowKey,
          { followsEnd: followsEndRef.current, scrollTop: geometry.scrollTop },
          MAX_NATIVE_CHAT_DISCLOSURES
        )
      }
    },
    [growing, marks, memory, rowKey]
  )

  // Stop before the scroll lands, so a growing box cannot pull back a wheel that is still moving up.
  const onWheel = useCallback((event: React.WheelEvent<HTMLDivElement>) => {
    const gesture = { kind: 'wheel', deltaY: event.deltaY, zoom: event.ctrlKey } as const
    if (readerGestureLeavesEnd(gesture, event.currentTarget)) {
      followsEndRef.current = false
    }
  }, [])

  return { scrollerRef, contentRef, onScroll, onWheel }
}
