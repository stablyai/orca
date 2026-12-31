import { useNativeChatViewDisconnect } from '../../pane/ownership/use-native-chat-view-disconnect'
import { useNativeChatReaderReturn } from './use-native-chat-reader-return'
import { useNativeChatTranscriptResize } from './use-native-chat-transcript-resize'
import { useNativeChatForwardedScroll } from './use-native-chat-forwarded-scroll'

import { useCallback, useEffectEvent, useLayoutEffect, useRef, useState } from 'react'
import type { UIEventHandler } from 'react'
import {
  distanceFromBottom,
  geometryOf,
  hasMeasurableViewport,
  isNearBottom,
  NATIVE_CHAT_FOLLOW_REARM_PX,
  nextFollowingEnd,
  shouldShowJumpToLatest,
  type ScrollGeometry
} from './native-chat-autoscroll'
import type {
  NativeChatTranscriptScroll,
  NativeChatTranscriptScrollOptions
} from './native-chat-transcript-scroll-types'
import type { NativeChatAlignEdge } from '../virtualization/use-native-chat-viewport-align'
import {
  holdNativeChatFreeSpace,
  nativeChatSelectedLine,
  type NativeChatHeldLine
} from './native-chat-held-free-space'
import { nextKeyedTranscriptState } from '../keyed-transcript-state'

export function useNativeChatTranscriptScroll({
  scrollRef,
  contentRef,
  itemCount,
  landing,
  isWorking,
  showsTailRow,
  isVisible,
  turnToggleRevision,
  alignToViewportTop,
  isAlignPending,
  scrollToEnd,
  restoreScrollOffset,
  consumeProgrammaticScroll,
  takePendingApplicationGeometry,
  reconcileReaderScroll,
  onLeaveEnd,
  onReturnToEnd,
  onToggleResumesFollowing,
  transcriptKey
}: NativeChatTranscriptScrollOptions): NativeChatTranscriptScroll {
  const [showJumpState, setShowJumpState] = useState({ key: transcriptKey, value: false })
  const showJump = showJumpState.key === transcriptKey ? showJumpState.value : false
  const setShowJump = useCallback(
    (shown: boolean) =>
      setShowJumpState((previous) => nextKeyedTranscriptState(previous, transcriptKey, shown)),
    [transcriptKey]
  )
  const followingRef = useRef(true)
  const previousGeometryRef = useRef<ScrollGeometry | null>(null)
  const readerReturn = useNativeChatReaderReturn(
    scrollRef,
    followingRef,
    previousGeometryRef,
    takePendingApplicationGeometry
  )
  const { performApplicationScroll, observeVisibility, readerAtEnd } = readerReturn
  const detachedScrollTopRef = useRef<number | null>(null)
  const isVisibleRef = useRef(isVisible)
  const previousIsVisibleRef = useRef(isVisible)
  const previousDistanceFromEndRef = useRef(Number.POSITIVE_INFINITY)
  const heldLineRef = useRef<NativeChatHeldLine | null>(null)
  const scrollToOffset = useCallback(
    (offset: number) => performApplicationScroll(() => restoreScrollOffset(offset)),
    [performApplicationScroll, restoreScrollOffset]
  )

  const syncScrollState = useCallback(
    (knownGeometry?: ScrollGeometry): ScrollGeometry | null => {
      holdNativeChatFreeSpace(
        scrollRef.current,
        contentRef.current,
        followingRef.current,
        scrollToOffset,
        heldLineRef.current
      )
      if (followingRef.current) {
        detachedScrollTopRef.current = null
        setShowJump(false)
        return knownGeometry ?? null
      }
      const element = scrollRef.current
      if (!isVisibleRef.current || !hasMeasurableViewport(element)) {
        return null
      }
      const geometry = knownGeometry ?? geometryOf(element)
      detachedScrollTopRef.current = geometry.scrollTop
      setShowJump(shouldShowJumpToLatest(false, geometry))
      return geometry
    },
    [contentRef, scrollRef, scrollToOffset, setShowJump]
  )

  const holdPlace = useCallback(() => {
    followingRef.current = false
    const element = scrollRef.current
    if (element) {
      previousDistanceFromEndRef.current = distanceFromBottom(geometryOf(element))
    }
    // Replace a pending virtualizer target before the browser applies the gesture.
    reconcileReaderScroll(true)
    syncScrollState()
  }, [reconcileReaderScroll, scrollRef, syncScrollState])
  const leaveEnd = useCallback(() => {
    onLeaveEnd?.()
    holdPlace()
  }, [onLeaveEnd, holdPlace])

  const { clearForwardedScroll, observeForwardedMovement, forwardedGesture, deferPinIfForwarding } =
    useNativeChatForwardedScroll({
      scrollRef,
      isVisibleRef,
      followingRef,
      previousGeometryRef,
      isAlignPending,
      performApplicationScroll,
      scrollToEnd,
      reconcileReaderScroll,
      readerLeavesEnd: leaveEnd
    })

  const readerLeavesEnd = useCallback(() => {
    clearForwardedScroll()
    leaveEnd()
  }, [clearForwardedScroll, leaveEnd])

  const followTo = useCallback(
    (offset?: number) => {
      holdNativeChatFreeSpace(scrollRef.current, contentRef.current, true, scrollToOffset)
      if (
        !isVisibleRef.current ||
        !hasMeasurableViewport(scrollRef.current) ||
        deferPinIfForwarding()
      ) {
        return false
      }
      clearForwardedScroll()
      performApplicationScroll(
        offset === undefined ? scrollToEnd : () => restoreScrollOffset(offset)
      )
      return true
    },
    [
      contentRef,
      clearForwardedScroll,
      deferPinIfForwarding,
      performApplicationScroll,
      restoreScrollOffset,
      scrollRef,
      scrollToEnd,
      scrollToOffset
    ]
  )

  const onScroll = useCallback<UIEventHandler<HTMLDivElement>>(
    (event) => {
      const element = scrollRef.current
      if (!isVisibleRef.current || !hasMeasurableViewport(element)) {
        return
      }
      const geometry = geometryOf(element)
      const pendingApplicationGeometry = takePendingApplicationGeometry?.() ?? null
      if (pendingApplicationGeometry) {
        previousGeometryRef.current = pendingApplicationGeometry
      }
      const previous = previousGeometryRef.current
      const programmatic = consumeProgrammaticScroll(event.nativeEvent, previous)
      observeForwardedMovement(geometry, programmatic)
      const wasFollowing = followingRef.current
      const settling = isAlignPending()
      followingRef.current = nextFollowingEnd({
        following: wasFollowing,
        programmatic,
        geometry,
        previous,
        previousDistanceFromEnd: previousDistanceFromEndRef.current,
        settling
      })
      if (wasFollowing && !followingRef.current) {
        clearForwardedScroll()
        onLeaveEnd?.()
      }
      reconcileReaderScroll(false)
      previousDistanceFromEndRef.current = distanceFromBottom(geometry)
      syncScrollState(geometry)
      if (readerReturn.readerReturned(geometry, programmatic)) {
        onReturnToEnd?.()
      }
      if (
        followingRef.current &&
        previous !== null &&
        !programmatic &&
        !settling &&
        !isNearBottom(geometry, NATIVE_CHAT_FOLLOW_REARM_PX)
      ) {
        followTo()
      }
    },
    [
      clearForwardedScroll,
      consumeProgrammaticScroll,
      isAlignPending,
      observeForwardedMovement,
      onLeaveEnd,
      onReturnToEnd,
      readerReturn,
      reconcileReaderScroll,
      scrollRef,
      followTo,
      syncScrollState,
      takePendingApplicationGeometry
    ]
  )

  const scrollToBottom = useCallback(
    (reason?: 'send') => {
      if (!isVisibleRef.current) {
        return
      }
      clearForwardedScroll()
      followingRef.current = true
      followTo()
      setShowJump(false)
      onReturnToEnd?.(reason)
    },
    [clearForwardedScroll, onReturnToEnd, followTo, setShowJump]
  )

  const repinIfFollowing = useCallback(() => {
    if (followingRef.current) {
      followTo()
    }
  }, [followTo])

  const scrollMessageToTop = useCallback(
    (element: HTMLElement, edge?: NativeChatAlignEdge, inset?: number) => {
      clearForwardedScroll()
      followingRef.current = false
      onLeaveEnd?.()
      alignToViewportTop(element, edge, inset)
    },
    [alignToViewportTop, clearForwardedScroll, onLeaveEnd]
  )

  useNativeChatViewDisconnect(() => {
    previousIsVisibleRef.current = isVisibleRef.current = false
    observeVisibility(false, false)
    takePendingApplicationGeometry?.()
  })

  const committedTranscriptKeyRef = useRef(transcriptKey)
  useLayoutEffect(() => {
    const swapped = committedTranscriptKeyRef.current !== transcriptKey
    committedTranscriptKeyRef.current = transcriptKey
    if (swapped) {
      followingRef.current = true
      detachedScrollTopRef.current = null
      previousGeometryRef.current = null
      previousDistanceFromEndRef.current = Number.POSITIVE_INFINITY
      takePendingApplicationGeometry?.()
    }
    if (isVisible !== previousIsVisibleRef.current || swapped) {
      clearForwardedScroll()
      if (!isVisible) {
        takePendingApplicationGeometry?.()
      }
    }
    const revealed = (isVisible && !previousIsVisibleRef.current) || (isVisible && swapped)
    isVisibleRef.current = isVisible
    previousIsVisibleRef.current = isVisible
    observeVisibility(isVisible, revealed)
    if (!isVisible) {
      return
    }
    if (!followingRef.current) {
      if (revealed) {
        if (detachedScrollTopRef.current !== null) {
          const offset = detachedScrollTopRef.current
          performApplicationScroll(() => restoreScrollOffset(offset))
        }
        followingRef.current = readerAtEnd(NATIVE_CHAT_FOLLOW_REARM_PX)
      }
      syncScrollState()
      return
    }
    followTo()
  }, [
    clearForwardedScroll,
    isVisible,
    itemCount,
    landing,
    isWorking,
    performApplicationScroll,
    readerAtEnd,
    observeVisibility,
    restoreScrollOffset,
    showsTailRow,
    followTo,
    syncScrollState,
    takePendingApplicationGeometry,
    transcriptKey
  ])

  // Toggling a turn can leave the reader at the end without a scroll event to resume following.
  const resumeFollowing = (): void => {
    followingRef.current = true
    onToggleResumesFollowing?.()
  }
  const onToggleReachesEnd = useEffectEvent(resumeFollowing)
  useLayoutEffect(() => {
    const element = scrollRef.current
    if (
      !followingRef.current &&
      hasMeasurableViewport(element) &&
      isNearBottom(geometryOf(element), NATIVE_CHAT_FOLLOW_REARM_PX)
    ) {
      onToggleReachesEnd()
    }
  }, [turnToggleRevision, scrollRef])

  useNativeChatTranscriptResize({
    scrollRef,
    contentRef,
    isVisibleRef,
    observeResize: readerReturn.observeResize,
    landing,
    animateGrowth: isWorking && itemCount === undefined,
    followingRef,
    followTo,
    syncScrollState,
    onShrinkToEnd: () => {
      if (!isAlignPending()) {
        resumeFollowing()
      }
    }
  })

  return {
    showJump,
    recordReaderScroll: readerReturn.recordReaderScroll,
    onScroll,
    scrollToBottom,
    readerAtEnd: readerReturn.readerAtEnd,
    repinIfFollowing,
    scrollMessageToTop,
    readerLeavesEnd,
    holdPlace: () => {
      holdPlace()
      heldLineRef.current = nativeChatSelectedLine(scrollRef.current, contentRef.current)
      return () => {
        heldLineRef.current = null
        followingRef.current = readerAtEnd(NATIVE_CHAT_FOLLOW_REARM_PX)
        syncScrollState()
      }
    },
    isFollowingEnd: readerReturn.isFollowingEnd,
    forwardedGesture
  }
}
