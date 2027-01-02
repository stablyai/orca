import { useCallback, useEffect, useRef } from 'react'
import {
  hasMeasurableViewport,
  isNearBottom,
  NATIVE_CHAT_FOLLOW_REARM_PX,
  readerGestureDirection,
  type ReaderGesture,
  type ScrollGeometry
} from './native-chat-autoscroll'

/** Tracks cross-frame forwarded scroll gestures so an upward reader gesture can break follow-end cleanly. */
export function useNativeChatForwardedScroll({
  scrollRef,
  isVisibleRef,
  followingRef,
  previousGeometryRef,
  isAlignPending,
  performApplicationScroll,
  scrollToEnd,
  reconcileReaderScroll,
  readerLeavesEnd
}: {
  scrollRef: React.RefObject<HTMLDivElement | null>
  isVisibleRef: React.RefObject<boolean>
  followingRef: React.RefObject<boolean>
  previousGeometryRef: React.RefObject<ScrollGeometry | null>
  isAlignPending: () => boolean
  performApplicationScroll: (write: () => void) => void
  scrollToEnd: () => void
  reconcileReaderScroll: (isTakingOver: boolean) => void
  readerLeavesEnd: () => void
}) {
  const forwardedInputRef = useRef(false)
  const forwardedMovementRef = useRef(false)
  const deferredPinRef = useRef(false)
  const forwardedFrameRef = useRef<number | null>(null)
  const clearForwardedScroll = useCallback(() => {
    forwardedInputRef.current = false
    forwardedMovementRef.current = false
    deferredPinRef.current = false
    if (forwardedFrameRef.current !== null) {
      window.cancelAnimationFrame(forwardedFrameRef.current)
      forwardedFrameRef.current = null
    }
  }, [])
  const invalidateForwardedGesture = useCallback(() => {
    forwardedInputRef.current = false
    forwardedMovementRef.current = false
    // A cancelled gesture still owes the following reader any growth held for it.
    if (!deferredPinRef.current) {
      clearForwardedScroll()
    }
  }, [clearForwardedScroll])
  const expireForwardedScroll = useCallback(() => {
    if (forwardedFrameRef.current === null) {
      // A scroll and its cross-frame input report may arrive in either order.
      forwardedFrameRef.current = window.requestAnimationFrame(() => {
        forwardedFrameRef.current = window.requestAnimationFrame(() => {
          const resumePin = deferredPinRef.current && followingRef.current
          clearForwardedScroll()
          if (resumePin && isVisibleRef.current && hasMeasurableViewport(scrollRef.current)) {
            performApplicationScroll(scrollToEnd)
          }
        })
      })
    }
  }, [
    clearForwardedScroll,
    followingRef,
    isVisibleRef,
    performApplicationScroll,
    scrollRef,
    scrollToEnd
  ])
  useEffect(() => clearForwardedScroll, [clearForwardedScroll])

  const observeForwardedMovement = useCallback(
    (geometry: ScrollGeometry, programmatic: boolean) => {
      const previous = previousGeometryRef.current
      if (!followingRef.current) {
        clearForwardedScroll()
        return
      }
      if (programmatic || isAlignPending()) {
        invalidateForwardedGesture()
        return
      }
      if (
        !previous ||
        geometry.scrollHeight - geometry.clientHeight <
          previous.scrollHeight - previous.clientHeight
      ) {
        return
      }
      if (
        geometry.scrollTop < previous.scrollTop &&
        !isNearBottom(geometry, NATIVE_CHAT_FOLLOW_REARM_PX)
      ) {
        forwardedMovementRef.current = true
        expireForwardedScroll()
      } else if (geometry.scrollTop > previous.scrollTop) {
        invalidateForwardedGesture()
      }
      if (forwardedInputRef.current && forwardedMovementRef.current) {
        clearForwardedScroll()
        readerLeavesEnd()
      }
    },
    [
      clearForwardedScroll,
      expireForwardedScroll,
      followingRef,
      invalidateForwardedGesture,
      isAlignPending,
      previousGeometryRef,
      readerLeavesEnd
    ]
  )

  const forwardedGesture = useCallback(
    (gesture: ReaderGesture) => {
      const element = scrollRef.current
      if (!followingRef.current || !isVisibleRef.current || !hasMeasurableViewport(element)) {
        clearForwardedScroll()
        return
      }
      if (gesture.kind !== 'touch-drag' && readerGestureDirection(gesture) >= 0) {
        invalidateForwardedGesture()
        return
      }
      forwardedInputRef.current = true
      expireForwardedScroll()
      if (
        forwardedMovementRef.current &&
        !isNearBottom(
          {
            scrollTop: element.scrollTop,
            scrollHeight: element.scrollHeight,
            clientHeight: element.clientHeight
          },
          NATIVE_CHAT_FOLLOW_REARM_PX
        )
      ) {
        clearForwardedScroll()
        readerLeavesEnd()
      } else {
        forwardedMovementRef.current = false
        reconcileReaderScroll(true)
      }
    },
    [
      clearForwardedScroll,
      expireForwardedScroll,
      followingRef,
      invalidateForwardedGesture,
      isVisibleRef,
      readerLeavesEnd,
      reconcileReaderScroll,
      scrollRef
    ]
  )

  const deferPinIfForwarding = useCallback((): boolean => {
    if (forwardedInputRef.current || forwardedMovementRef.current) {
      deferredPinRef.current = true
      return true
    }
    return false
  }, [])

  const hasDeferredPin = useCallback(() => deferredPinRef.current, [])
  return {
    hasDeferredPin,
    clearForwardedScroll,
    observeForwardedMovement,
    forwardedGesture,
    deferPinIfForwarding
  }
}
