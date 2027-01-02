import { useNativeChatViewDisconnect } from '../../pane/ownership/use-native-chat-view-disconnect'
import { useNativeChatReaderReturn } from './use-native-chat-reader-return'
import { useNativeChatFocusScroll } from './use-native-chat-focus-scroll'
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
import { holdNativeChatFreeSpace } from './native-chat-held-free-space'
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
  const clampedTop = useRef<ClampedPosition | null>(null)
  const readerNavigationRef = useRef(Symbol())
  const detachedScrollTopRef = useRef<number | null>(null)
  const isVisibleRef = useRef(isVisible)
  const previousIsVisibleRef = useRef(isVisible)
  const previousDistanceFromEndRef = useRef(Number.POSITIVE_INFINITY)

  const syncScrollState = useCallback(
    (knownGeometry?: ScrollGeometry): ScrollGeometry | null => {
      holdNativeChatFreeSpace(scrollRef.current, contentRef.current, followingRef.current)
      if (followingRef.current) {
        clampedTop.current = null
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
    [contentRef, scrollRef, setShowJump]
  )

  const holdPlace = useCallback(() => {
    clampedTop.current = null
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
    readerNavigationRef.current = Symbol()
    onLeaveEnd?.()
    holdPlace()
  }, [onLeaveEnd, holdPlace])

  useNativeChatFocusScroll(scrollRef, previousGeometryRef, leaveEnd)

  const {
    clearForwardedScroll,
    observeForwardedMovement,
    forwardedGesture,
    deferPinIfForwarding,
    hasDeferredPin
  } = useNativeChatForwardedScroll({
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
      holdNativeChatFreeSpace(scrollRef.current, contentRef.current, true)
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
      scrollToEnd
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
      if (
        readerWasClamped(wasFollowing, settling, programmatic, previous, geometry) &&
        clampedTop.current === null
      ) {
        clampedTop.current = captureClampedPosition(element, previous!, geometry)
      }
      followingRef.current = nextFollowingEnd({
        following: wasFollowing,
        programmatic,
        geometry,
        previous,
        previousDistanceFromEnd: previousDistanceFromEndRef.current,
        settling
      })
      if (readerMoved(programmatic, settling, previous, geometry)) {
        clampedTop.current = null
        readerNavigationRef.current = Symbol()
      }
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
      const deferred = hasDeferredPin()
      clearForwardedScroll()
      const alreadyFollowing = followingRef.current
      followingRef.current = true
      // An accepted send at the live edge already has a measured follow in progress.
      if (reason !== 'send' || !alreadyFollowing || deferred) {
        followTo()
      }
      setShowJump(false)
      onReturnToEnd?.(reason)
    },
    [clearForwardedScroll, hasDeferredPin, onReturnToEnd, followTo, setShowJump]
  )

  const repinIfFollowing = useCallback(() => {
    if (followingRef.current) {
      followTo()
    }
  }, [followTo])

  const scrollMessageToTop = useCallback(
    (element: HTMLElement, edge?: NativeChatAlignEdge, inset?: number) => {
      clearForwardedScroll()
      clampedTop.current = null
      followingRef.current = false
      onLeaveEnd?.()
      alignToViewportTop(element, edge, inset)
    },
    [alignToViewportTop, clearForwardedScroll, onLeaveEnd]
  )

  useNativeChatViewDisconnect(() => {
    clampedTop.current = null
    previousIsVisibleRef.current = isVisibleRef.current = false
    observeVisibility(false, false)
    takePendingApplicationGeometry?.()
  })

  const measured = itemCount === undefined && typeof ResizeObserver !== 'undefined'
  const workState = measured ? undefined : isWorking
  const tailState = measured ? undefined : showsTailRow
  const committedTranscriptKeyRef = useRef(transcriptKey)
  useLayoutEffect(() => {
    const swapped = committedTranscriptKeyRef.current !== transcriptKey
    committedTranscriptKeyRef.current = transcriptKey
    if (swapped) {
      followingRef.current = true
      clampedTop.current = null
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
      if (revealed && detachedScrollTopRef.current !== null) {
        const offset = detachedScrollTopRef.current
        performApplicationScroll(() => restoreScrollOffset(offset))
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
    workState,
    performApplicationScroll,
    observeVisibility,
    restoreScrollOffset,
    tailState,
    followTo,
    syncScrollState,
    takePendingApplicationGeometry,
    transcriptKey
  ])

  useNativeChatToggleEnd(turnToggleRevision, scrollRef, followingRef, onToggleResumesFollowing)

  useNativeChatTranscriptResize({
    scrollRef,
    contentRef,
    isVisibleRef,
    observeResize: readerReturn.observeResize,
    landing,
    animateGrowth: measured,
    followingRef,
    followTo,
    syncScrollState,
    onViewportShrink: (geometry) =>
      restoreClampedPosition(
        clampedTop,
        scrollRef.current,
        geometry,
        isAlignPending(),
        performApplicationScroll,
        restoreScrollOffset
      )
  })

  return {
    showJump,
    recordReaderScroll: () => {
      clampedTop.current = null
      readerReturn.recordReaderScroll()
    },
    onScroll,
    scrollToBottom,
    readerAtEnd: readerReturn.readerAtEnd,
    repinIfFollowing,
    scrollMessageToTop,
    readerLeavesEnd,
    holdPlace: () => {
      holdPlace()
      return () => {
        followingRef.current = readerAtEnd(NATIVE_CHAT_FOLLOW_REARM_PX)
        syncScrollState()
      }
    },
    isFollowingEnd: readerReturn.isFollowingEnd,
    readerNavigationToken: useCallback(() => readerNavigationRef.current, []),
    forwardedGesture
  }
}

function readerWasClamped(
  following: boolean,
  settling: boolean,
  programmatic: boolean,
  previous: ScrollGeometry | null,
  geometry: ScrollGeometry
): boolean {
  return (
    !following &&
    !settling &&
    !programmatic &&
    previous !== null &&
    geometry.clientHeight > previous.clientHeight &&
    geometry.scrollTop < previous.scrollTop &&
    isNearBottom(geometry, NATIVE_CHAT_FOLLOW_REARM_PX)
  )
}

function restoreClampedPosition(
  clampedTop: React.RefObject<ClampedPosition | null>,
  container: HTMLElement | null,
  geometry: ScrollGeometry,
  aligning: boolean,
  performApplicationScroll: (write: () => void) => void,
  restoreScrollOffset: (top: number) => void
): void {
  const held = clampedTop.current
  if (held === null || aligning || !container) {
    return
  }
  if (!held.anchor.isConnected) {
    clampedTop.current = null
    return
  }
  const desired =
    geometry.scrollTop +
    held.anchor.getBoundingClientRect().top -
    container.getBoundingClientRect().top -
    held.offset
  const target = Math.min(desired, geometry.scrollHeight - geometry.clientHeight)
  if (target > geometry.scrollTop) {
    performApplicationScroll(() => restoreScrollOffset(target))
  }
  if (target === desired) {
    clampedTop.current = null
  }
}

type ClampedPosition = { anchor: HTMLElement; offset: number }

function captureClampedPosition(
  container: HTMLElement,
  previous: ScrollGeometry,
  geometry: ScrollGeometry
): ClampedPosition | null {
  const top = container.getBoundingClientRect().top
  const anchor = Array.from(
    container.querySelectorAll<HTMLElement>(
      '[data-native-chat-window] > [data-index], [data-native-chat-waiting-index]'
    )
  ).find(
    (row) => row.getBoundingClientRect().bottom > top + previous.scrollTop - geometry.scrollTop
  )
  return anchor
    ? {
        anchor,
        offset: anchor.getBoundingClientRect().top - top + geometry.scrollTop - previous.scrollTop
      }
    : null
}

function useNativeChatToggleEnd(
  turnToggleRevision: NativeChatTranscriptScrollOptions['turnToggleRevision'],
  scrollRef: React.RefObject<HTMLDivElement | null>,
  followingRef: React.RefObject<boolean>,
  onToggleResumesFollowing: (() => void) | undefined
): void {
  // Toggling a turn can leave the reader at the end without a scroll event to resume following.
  const resumeFollowing = (): void => {
    followingRef.current = true
    onToggleResumesFollowing?.()
  }
  const onToggleReachesEnd = useEffectEvent(resumeFollowing)
  const previousToggle = useRef(turnToggleRevision)
  useLayoutEffect(() => {
    if (previousToggle.current === turnToggleRevision) {
      return
    }
    previousToggle.current = turnToggleRevision
    const element = scrollRef.current
    if (
      !followingRef.current &&
      hasMeasurableViewport(element) &&
      isNearBottom(geometryOf(element), NATIVE_CHAT_FOLLOW_REARM_PX)
    ) {
      onToggleReachesEnd()
    }
  }, [turnToggleRevision, scrollRef])
}

function readerMoved(
  programmatic: boolean,
  settling: boolean,
  previous: ScrollGeometry | null,
  geometry: ScrollGeometry
): boolean {
  return (
    !programmatic &&
    !settling &&
    previous !== null &&
    previous.clientHeight === geometry.clientHeight &&
    previous.scrollHeight === geometry.scrollHeight &&
    previous.scrollTop !== geometry.scrollTop
  )
}
