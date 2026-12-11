import { useCallback, useMemo, useRef, useState } from 'react'
import { createProgrammaticScrollMarks } from '@/lib/list-interaction/virtualized-scrolling/programmatic-scroll-marks'
import {
  geometryOf,
  isNearBottom,
  NATIVE_CHAT_FOLLOW_REARM_PX,
  type ScrollGeometry
} from '../native-chat/viewport/scroll/native-chat-autoscroll'
import { useNativeChatReaderScrollInput } from '../native-chat/viewport/scroll/native-chat-reader-scroll-input'
import { useNativeChatToolRunScroll } from '../native-chat/viewport/scroll/native-chat-transcript-scroll-context'
import { useNativeChatTranscriptScroll } from '../native-chat/viewport/scroll/use-native-chat-transcript-scroll'
import { useBotTranscriptReaderAnchor } from './use-bot-transcript-reader-anchor'

function noop(): void {}

function noCopyText(): null {
  return null
}

type RoomViewportUpdate = { kind: 'navigation'; target?: HTMLElement } | { kind: 'follow' }

/** Native chat's follow policy on an unwindowed bot list (a room's transcript, an item's activity):
 * every scroll write is marked as Orca's own. */
export function useBotTranscriptFollow({
  messageCopyText,
  preserveReaderOnViewportResize = false,
  measuredRoom = false,
  ...input
}: {
  itemCount: number
  isWorking: boolean
  isVisible: boolean
  preserveReaderOnViewportResize?: boolean
  measuredRoom?: boolean
  messageCopyText?: (messageId: string) => string | null
}) {
  const scrollRef = useRef<HTMLDivElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const inactiveAnchorRef = useRef<HTMLDivElement>(null)
  const viewportListeners = useRef<Set<(update: RoomViewportUpdate) => void> | null>(null)
  const publishRoomUpdate = useCallback(
    (update: RoomViewportUpdate) => {
      if (measuredRoom && viewportListeners.current) {
        viewportListeners.current.forEach((listener) => listener(update))
      }
    },
    [measuredRoom]
  )
  const [marks] = useState(createProgrammaticScrollMarks)
  const scrollTo = useCallback(
    (offset: number) => {
      const element = scrollRef.current
      const previous = element?.scrollTop
      if (element) {
        element.scrollTop = offset
      }
      if (element && element.scrollTop !== previous) {
        marks.mark(element.scrollTop)
      }
    },
    [marks]
  )
  const scroll = useNativeChatTranscriptScroll({
    scrollRef,
    contentRef,
    ...input,
    showsTailRow: false,
    alignToViewportTop: useCallback(
      (row: HTMLElement, edge?: 'start' | 'end', inset = 0) => {
        const scroller = scrollRef.current
        if (!scroller) {
          return
        }
        const scrollerRect = scroller.getBoundingClientRect()
        // Unscale rect deltas when an ancestor animates with transform: scale() (e.g. popover zoom-in-95).
        const scale = scroller.offsetHeight > 0 ? scrollerRect.height / scroller.offsetHeight : 1
        const visualDelta = row.getBoundingClientRect().top - scrollerRect.top
        const layoutDelta = scale > 0 ? visualDelta / scale : visualDelta
        const rowTop = layoutDelta + scroller.scrollTop
        if (edge === 'end') {
          // The row's end at the viewport's bottom, for a row taller than the room below the header.
          scrollTo(Math.max(0, rowTop + row.offsetHeight - scroller.clientHeight))
          return
        }
        const stickyTop = Number.parseFloat(scroller.style.scrollPaddingTop) || 0
        scrollTo(Math.max(0, rowTop - stickyTop - inset))
      },
      [scrollTo]
    ),
    isAlignPending: useCallback(() => false, []),
    scrollToEnd: useCallback(() => scrollTo(scrollRef.current?.scrollHeight ?? 0), [scrollTo]),
    restoreScrollOffset: scrollTo,
    consumeProgrammaticScroll: useCallback(
      (event: Event, previous: ScrollGeometry | null) => {
        const element = scrollRef.current
        if (!element) {
          return false
        }
        const geometry = geometryOf(element)
        const marked = marks.consume(
          event,
          geometry.scrollTop,
          Math.max(0, geometry.scrollHeight - geometry.clientHeight)
        )
        // Growing the viewport can clamp it to the tail without any reader input.
        return (
          marked ||
          (preserveReaderOnViewportResize &&
            previous !== null &&
            geometry.clientHeight > previous.clientHeight &&
            geometry.scrollTop < previous.scrollTop &&
            isNearBottom(geometry, NATIVE_CHAT_FOLLOW_REARM_PX))
        )
      },
      [marks, preserveReaderOnViewportResize]
    ),
    reconcileReaderScroll: noop
  })
  const toolRunScroll = useNativeChatToolRunScroll(
    scrollRef,
    input.isVisible,
    { markProgrammaticScroll: marks.mark },
    scroll
  )
  const recordAnchor = useBotTranscriptReaderAnchor({
    scrollRef,
    contentRef: measuredRoom ? inactiveAnchorRef : contentRef,
    readerAtEnd: scroll.readerAtEnd,
    scrollTo
  })
  const followScroll = scroll.onScroll
  const { isFollowingEnd, scrollToBottom, scrollMessageToTop } = scroll
  const onScroll = useCallback(
    (event: React.UIEvent<HTMLDivElement>) => {
      const followed = measuredRoom && isFollowingEnd()
      followScroll(event)
      recordAnchor()
      if (measuredRoom && followed !== isFollowingEnd()) {
        publishRoomUpdate({ kind: 'follow' })
      }
    },
    [followScroll, isFollowingEnd, measuredRoom, publishRoomUpdate, recordAnchor]
  )
  const reader = useNativeChatReaderScrollInput(scrollRef, {
    onReaderScroll: noop,
    onLeaveEnd: scroll.readerLeavesEnd,
    onScrollGesture: scroll.forwardedGesture
  })
  const { revealFindMatch } = reader
  const measuredRevealFindMatch = useCallback(
    (match: Range, bar: DOMRectReadOnly | null) => {
      revealFindMatch(match, bar)
      publishRoomUpdate({
        kind: 'navigation',
        target: match.startContainer.parentElement ?? undefined
      })
    },
    [publishRoomUpdate, revealFindMatch]
  )
  const transcriptRef = useMemo(
    () => ({
      current: {
        revealFindMatch: measuredRoom ? measuredRevealFindMatch : revealFindMatch,
        messageCopyText: messageCopyText ?? noCopyText
      }
    }),
    [measuredRevealFindMatch, measuredRoom, messageCopyText, revealFindMatch]
  )
  const jumpRoomToLatest = useCallback(
    (reason?: 'send') => {
      scrollToBottom(reason)
      publishRoomUpdate({ kind: 'navigation' })
    },
    [publishRoomUpdate, scrollToBottom]
  )
  const scrollRoomMessageToTop = useCallback(
    (row: HTMLElement) => {
      scrollMessageToTop(row)
      publishRoomUpdate({ kind: 'navigation', target: row })
    },
    [publishRoomUpdate, scrollMessageToTop]
  )
  const roomViewport = useMemo(
    () => ({
      scroller: () => scrollRef.current,
      column: () => contentRef.current,
      isFollowingEnd,
      observe(listener: (update: RoomViewportUpdate) => void) {
        const listeners =
          viewportListeners.current ?? new Set<(update: RoomViewportUpdate) => void>()
        viewportListeners.current = listeners
        listeners.add(listener)
        return () => {
          listeners.delete(listener)
          if (listeners.size === 0) {
            viewportListeners.current = null
          }
        }
      },
      wroteScroll(event: Event) {
        const element = scrollRef.current
        return (
          element !== null &&
          marks.consume(
            event,
            element.scrollTop,
            Math.max(0, element.scrollHeight - element.clientHeight)
          )
        )
      },
      correctReader(offset: number) {
        if (!isFollowingEnd()) {
          scrollTo(offset)
        }
      },
      pinFollowingEnd() {
        if (isFollowingEnd()) {
          scrollTo(scrollRef.current?.scrollHeight ?? 0)
        }
      }
    }),
    [isFollowingEnd, marks, scrollTo]
  )
  return {
    roomViewport,
    scrollRef,
    contentRef,
    scrollerProps: { ...reader.scrollerProps, onScroll },
    toolRunScroll,
    showJump: scroll.showJump,
    jumpToLatest: measuredRoom ? jumpRoomToLatest : scrollToBottom,
    leaveEnd: scroll.readerLeavesEnd,
    forwardedGesture: reader.forwardedGesture,
    transcriptRef,
    scrollMessageToTop: measuredRoom ? scrollRoomMessageToTop : scrollMessageToTop
  }
}

export type BotGroupRoomViewport = ReturnType<typeof useBotTranscriptFollow>['roomViewport']
