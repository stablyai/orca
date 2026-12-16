import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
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
import {
  announceNativeChatMessagesChanged,
  useNativeChatMessageRevealAnswer,
  type NativeChatRevealMessage
} from '../native-chat/composer/reply/native-chat-reply-context'
import { useBotTranscriptReaderAnchor } from './use-bot-transcript-reader-anchor'
import type { BotGroupTranscriptRows } from './bot-group-transcript-rows'

function noop(): void {}

function noCopyText(): null {
  return null
}

/** Native chat's follow policy on a bot list (a room's transcript, an item's activity):
 * every scroll write is marked as Orca's own. */
export function useBotTranscriptFollow({
  rows,
  preserveReaderOnViewportResize = false,
  disableReaderAnchor = false,
  ...input
}: {
  itemCount: number
  isWorking: boolean
  isVisible: boolean
  preserveReaderOnViewportResize?: boolean
  disableReaderAnchor?: boolean
  rows?: BotGroupTranscriptRows
}) {
  const scrollRef = useRef<HTMLDivElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const [marks] = useState(createProgrammaticScrollMarks)
  const cancelRestoreRef = useRef<(() => void) | null>(null)
  const cancelRestore = useCallback(() => cancelRestoreRef.current?.(), [])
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
    onReturnToEnd: cancelRestore,
    alignToViewportTop: useCallback(
      (row: HTMLElement, edge?: 'start' | 'end', inset = 0) => {
        cancelRestore()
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
      [cancelRestore, scrollTo]
    ),
    isAlignPending: useCallback(() => cancelRestoreRef.current !== null, []),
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
  const followScroll = scroll.onScroll
  const onScroll = useCallback(
    (event: React.UIEvent<HTMLDivElement>) => {
      followScroll(event)
      recordAnchor()
    },
    [followScroll, recordAnchor]
  )
  const { readerLeavesEnd, scrollToBottom } = scroll
  // Measuring newly mounted posts interrupts the browser's smooth Home and End scroll.
  const onBoundaryKey = useCallback(
    (key: 'Home' | 'End') => {
      if (key === 'End') {
        scrollToBottom()
      } else {
        readerLeavesEnd()
        scrollTo(0)
      }
    },
    [readerLeavesEnd, scrollToBottom, scrollTo]
  )
  const reader = useNativeChatReaderScrollInput(scrollRef, {
    onBoundaryKey: rows ? onBoundaryKey : undefined,
    onReaderAct: cancelRestore,
    onReaderScroll: cancelRestore,
    onLeaveEnd: scroll.readerLeavesEnd,
    onScrollGesture: scroll.forwardedGesture
  })
  // Group transcripts keep the quoted row mounted while the reply is active.
  const { scrollMessageToTop } = scroll
  const revealMessage = useCallback(
    ({ messageId }: NativeChatRevealMessage, probe: boolean) => {
      const row = contentRef.current?.querySelector<HTMLElement>(
        `[data-native-chat-message-id="${CSS.escape(messageId)}"]`
      )
      if (row && !probe) {
        scrollMessageToTop(row)
      }
      return row ? messageId : null
    },
    [scrollMessageToTop]
  )
  useNativeChatMessageRevealAnswer(scrollRef, rows ? revealMessage : null)
  // A message drawn or gone makes a reply ask again whether its original is here.
  useEffect(
    () => rows?.subscribe(() => announceNativeChatMessagesChanged(scrollRef.current)),
    [rows]
  )
  const transcriptRef = useMemo(
    () => ({
      current: {
        revealFindMatch: reader.revealFindMatch,
        messageCopyText: rows?.messageCopyText ?? noCopyText,
        messageReplyBot: rows?.messageReplyBot
      }
    }),
    [reader.revealFindMatch, rows]
  )
  return {
    scrollRef,
    contentRef,
    scrollerProps: { ...reader.scrollerProps, onScroll },
    toolRunScroll,
    showJump: scroll.showJump,
    jumpToLatest: scroll.scrollToBottom,
    readerAtEnd: scroll.readerAtEnd,
    isFollowingEnd: scroll.isFollowingEnd,
    cancelRestoreRef,
    scrollToOffset: scrollTo,
    leaveEnd: scroll.readerLeavesEnd,
    forwardedGesture: reader.forwardedGesture,
    transcriptRef,
    scrollMessageToTop,
    programmaticScrollMarks: marks
  }
}
