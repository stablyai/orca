import { useCallback, useRef } from 'react'
import {
  geometryOf,
  hasMeasurableViewport,
  isNearBottom,
  NATIVE_CHAT_FOLLOW_REARM_PX,
  type ScrollGeometry
} from './native-chat-autoscroll'

/** Browser clamps also scroll; only a reader's movement may release browsed history. */
export function useNativeChatReaderReturn(
  scrollRef: React.RefObject<HTMLElement | null>,
  followingRef: React.RefObject<boolean>,
  previousGeometryRef: React.RefObject<ScrollGeometry | null>,
  takePendingApplicationGeometry?: () => ScrollGeometry | null
) {
  const input = useRef(false)
  const recordReaderScroll = useCallback(() => {
    input.current = true
  }, [])
  const observeGeometry = useCallback(
    (geometry: ScrollGeometry, programmatic: boolean): ScrollGeometry | null => {
      const previous = previousGeometryRef.current
      previousGeometryRef.current = geometry
      if (
        !previous ||
        geometry.clientHeight !== previous.clientHeight ||
        (!programmatic && geometry.scrollHeight < previous.scrollHeight)
      ) {
        input.current = false
        return null
      }
      return previous
    },
    [previousGeometryRef]
  )
  const observeVisibility = useCallback(
    (isVisible: boolean, revealed: boolean) => {
      if (!isVisible) {
        input.current = false
        previousGeometryRef.current = null
      } else if (revealed || previousGeometryRef.current === null) {
        input.current = false
        const element = scrollRef.current
        previousGeometryRef.current = hasMeasurableViewport(element) ? geometryOf(element) : null
      }
    },
    [previousGeometryRef, scrollRef]
  )
  const observeResize = useCallback(
    (geometry: ScrollGeometry) => {
      const previous = previousGeometryRef.current
      // A moved offset still owes its classified scroll event, including measurement compensation.
      if (previous && geometry.scrollTop !== previous.scrollTop) {
        return
      }
      observeGeometry(geometry, false)
    },
    [observeGeometry, previousGeometryRef]
  )
  const performApplicationScroll = useCallback(
    (write: () => void) => {
      const element = scrollRef.current
      const previous = element?.scrollTop
      write()
      if (!hasMeasurableViewport(element)) {
        return
      }
      const geometry = geometryOf(element)
      if (geometry.scrollTop !== previous) {
        observeGeometry(geometry, true)
        return
      }
      // Record a browser shrink-clamp at the end so a later regrow scroll is not read as upward movement.
      const pending = takePendingApplicationGeometry?.() ?? null
      const baseline = pending ?? previousGeometryRef.current
      if (
        followingRef.current &&
        baseline &&
        geometry.scrollTop < baseline.scrollTop &&
        isNearBottom(geometry, NATIVE_CHAT_FOLLOW_REARM_PX)
      ) {
        observeGeometry(geometry, false)
      } else if (pending) {
        previousGeometryRef.current = pending
      }
    },
    [followingRef, observeGeometry, previousGeometryRef, scrollRef, takePendingApplicationGeometry]
  )
  const readerReturned = (geometry: ScrollGeometry, programmatic: boolean): boolean => {
    const start = observeGeometry(geometry, programmatic)
    if (
      !start ||
      !input.current ||
      programmatic ||
      !followingRef.current ||
      geometry.scrollTop <= start.scrollTop
    ) {
      return false
    }
    input.current = false
    return true
  }
  const readerAtEnd = useCallback(
    (threshold = NATIVE_CHAT_FOLLOW_REARM_PX) => {
      const element = scrollRef.current
      return (
        followingRef.current ||
        (hasMeasurableViewport(element) && isNearBottom(geometryOf(element), threshold))
      )
    },
    [followingRef, scrollRef]
  )
  const isFollowingEnd = useCallback(() => followingRef.current, [followingRef])
  return {
    recordReaderScroll,
    readerReturned,
    readerAtEnd,
    isFollowingEnd,
    observeVisibility,
    observeResize,
    performApplicationScroll
  }
}
