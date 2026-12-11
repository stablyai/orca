import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createProgrammaticScrollMarks } from '@/lib/list-interaction/virtualized-scrolling/programmatic-scroll-marks'
import { useNativeChatViewMemory } from '../native-chat/pane/ownership/native-chat-view-memory'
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

/** Native chat's follow policy on an unwindowed bot list (a room's transcript, an item's activity):
 * every scroll write is marked as Orca's own. */
export function useBotTranscriptFollow({
  messageCopyText,
  preserveReaderOnViewportResize = false,
  disableReaderAnchor = false,
  ...input
}: {
  itemCount: number
  isWorking: boolean
  isVisible: boolean
  preserveReaderOnViewportResize?: boolean
  disableReaderAnchor?: boolean
  messageCopyText?: (messageId: string) => string | null
}) {
  const scrollRef = useRef<HTMLDivElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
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
    contentRef,
    readerAtEnd: scroll.readerAtEnd,
    scrollTo,
    enabled: !disableReaderAnchor
  })
  const readingPositionMemory = useNativeChatViewMemory<{ atEnd: boolean; scrollTop: number }>(
    'bot-group-reading-position'
  )
  const readingPositionRef = useRef<{ atEnd: boolean; scrollTop: number }>({
    atEnd: true,
    scrollTop: 0
  })
  const restoredReadingPositionRef = useRef(false)
  const readerAtEnd = scroll.readerAtEnd
  const readerLeavesEnd = scroll.readerLeavesEnd
  useLayoutEffect(() => {
    if (!restoredReadingPositionRef.current && input.isVisible && input.itemCount > 0) {
      restoredReadingPositionRef.current = true
      const saved = readingPositionMemory.saved
      if (saved && !saved.atEnd && saved.scrollTop > 0) {
        readingPositionRef.current = saved
        readerLeavesEnd()
        scrollTo(saved.scrollTop)
      }
    }
  }, [input.isVisible, input.itemCount, readerLeavesEnd, readingPositionMemory.saved, scrollTo])
  useLayoutEffect(
    () => () => {
      // Write to tab view memory only on unmount so scrolling never notifies view-state subscribers.
      const element = scrollRef.current
      if (element) {
        readingPositionRef.current = { atEnd: readerAtEnd(), scrollTop: element.scrollTop }
      }
      readingPositionMemory.write(readingPositionRef.current)
    },
    [readerAtEnd, readingPositionMemory]
  )
  const followScroll = scroll.onScroll
  const onScroll = useCallback(
    (event: React.UIEvent<HTMLDivElement>) => {
      followScroll(event)
      recordAnchor()
      readingPositionRef.current = {
        atEnd: readerAtEnd(),
        scrollTop: event.currentTarget.scrollTop
      }
    },
    [followScroll, readerAtEnd, recordAnchor]
  )
  const reader = useNativeChatReaderScrollInput(scrollRef, {
    onReaderScroll: noop,
    onLeaveEnd: scroll.readerLeavesEnd,
    onScrollGesture: scroll.forwardedGesture
  })
  const transcriptRef = useMemo(
    () => ({
      current: {
        revealFindMatch: reader.revealFindMatch,
        messageCopyText: messageCopyText ?? noCopyText
      }
    }),
    [reader.revealFindMatch, messageCopyText]
  )
  return {
    scrollRef,
    contentRef,
    scrollerProps: { ...reader.scrollerProps, onScroll },
    toolRunScroll,
    showJump: scroll.showJump,
    jumpToLatest: scroll.scrollToBottom,
    leaveEnd: scroll.readerLeavesEnd,
    forwardedGesture: reader.forwardedGesture,
    transcriptRef,
    scrollMessageToTop: scroll.scrollMessageToTop,
    programmaticScrollMarks: marks
  }
}
