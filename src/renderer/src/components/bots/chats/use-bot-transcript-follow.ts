import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { createProgrammaticScrollMarks } from '@/lib/list-interaction/virtualized-scrolling/programmatic-scroll-marks'
import {
  geometryOf,
  isNearBottom,
  NATIVE_CHAT_FOLLOW_REARM_PX,
  type ScrollGeometry
} from '../../native-chat/viewport/scroll/native-chat-autoscroll'
import { nativeChatDockFade } from '../../native-chat/appearance/native-chat-dock-fade'
import { useNativeChatReaderScrollInput } from '../../native-chat/viewport/scroll/native-chat-reader-scroll-input'
import { useNativeChatToolRunScroll } from '../../native-chat/viewport/scroll/native-chat-transcript-scroll-context'
import { useNativeChatTranscriptScroll } from '../../native-chat/viewport/scroll/use-native-chat-transcript-scroll'
import {
  announceNativeChatMessagesChanged,
  useNativeChatMessageRevealAnswer,
  type NativeChatRevealMessage
} from '../../native-chat/composer/reply/native-chat-reply-context'
import { useBotTranscriptReaderAnchor } from './use-bot-transcript-reader-anchor'
import type { BotGroupTranscriptRows } from '../groups/bot-group-transcript-rows'

function noop(): void {}

function noCopyText(): null {
  return null
}

/** Native chat's follow policy on an unwindowed bot list (a room's transcript, an item's activity):
 * every scroll write is marked as Orca's own. */
export function useBotTranscriptFollow({
  rows,
  revealRow,
  cancelRestoreRef,
  onReaderScroll = noop,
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
  /** Goes to a loaded message, whether or not its row is drawn. */
  revealRow?: RefObject<((messageId: string) => boolean) | null>
  cancelRestoreRef?: RefObject<(() => void) | null>
  onReaderScroll?: () => void
}) {
  const scrollRef = useRef<HTMLDivElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const pendingApplicationGeometryRef = useRef<ScrollGeometry | null>(null)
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
  const recordApplicationGeometry = useCallback((geometry: ScrollGeometry) => {
    pendingApplicationGeometryRef.current = geometry
  }, [])
  const takePendingApplicationGeometry = useCallback(() => {
    const geometry = pendingApplicationGeometryRef.current
    pendingApplicationGeometryRef.current = null
    return geometry
  }, [])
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
        cancelRestoreRef?.current?.()
        const scrollerRect = scroller.getBoundingClientRect()
        // Unscale rect deltas when an ancestor animates with transform: scale() (e.g. popover zoom-in-95).
        const scale = scroller.offsetHeight > 0 ? scrollerRect.height / scroller.offsetHeight : 1
        const visualDelta = row.getBoundingClientRect().top - scrollerRect.top
        const layoutDelta = scale > 0 ? visualDelta / scale : visualDelta
        const rowTop = layoutDelta + scroller.scrollTop
        if (edge === 'end') {
          // The row's end just above the end fade, for a row taller than the room below the header.
          const room = scroller.clientHeight - nativeChatDockFade(scroller)
          scrollTo(Math.max(0, rowTop + row.offsetHeight - room))
          return
        }
        const stickyTop = Number.parseFloat(scroller.style.scrollPaddingTop) || 0
        scrollTo(Math.max(0, rowTop - stickyTop - inset))
      },
      [cancelRestoreRef, scrollTo]
    ),
    isAlignPending: useCallback(() => false, []),
    scrollToEnd: useCallback(() => scrollTo(scrollRef.current?.scrollHeight ?? 0), [scrollTo]),
    restoreScrollOffset: scrollTo,
    takePendingApplicationGeometry,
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
        if (marked || !previous || geometry.scrollTop === previous.scrollTop) {
          return marked
        }
        // Tabbing and drag selection can move the reader in either direction without a wheel gesture.
        if (
          event.isTrusted &&
          previous.scrollHeight === geometry.scrollHeight &&
          previous.clientHeight === geometry.clientHeight
        ) {
          cancelRestoreRef?.current?.()
        }
        // Growing the viewport can clamp it to the tail without any reader input.
        return (
          geometry.scrollTop < previous.scrollTop &&
          preserveReaderOnViewportResize &&
          geometry.clientHeight > previous.clientHeight &&
          isNearBottom(geometry, NATIVE_CHAT_FOLLOW_REARM_PX)
        )
      },
      [cancelRestoreRef, marks, preserveReaderOnViewportResize]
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
    followingEnd: scroll.isFollowingEnd,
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
  const reader = useNativeChatReaderScrollInput(scrollRef, {
    onReaderScroll,
    // Scroll keys go through onReaderScroll. Only a key activating content takes over here.
    onReaderAct: useCallback(
      (event?: React.KeyboardEvent<HTMLDivElement>) => {
        if (
          !event ||
          (event.target !== event.currentTarget && (event.key === 'Enter' || event.key === ' '))
        ) {
          cancelRestoreRef?.current?.()
        }
      },
      [cancelRestoreRef]
    ),
    onLeaveEnd: scroll.readerLeavesEnd,
    onScrollGesture: scroll.forwardedGesture
  })
  const { scrollMessageToTop } = scroll
  const revealMessage = useCallback(
    ({ messageId }: NativeChatRevealMessage, probe: boolean) => {
      if (!probe && revealRow?.current?.(messageId)) {
        return messageId
      }
      const row = contentRef.current?.querySelector<HTMLElement>(
        `[data-native-chat-message-id="${CSS.escape(messageId)}"]`
      )
      if (row && !probe) {
        scrollMessageToTop(row)
      }
      return row ? messageId : null
    },
    [revealRow, scrollMessageToTop]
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
    repinIfFollowing: scroll.repinIfFollowing,
    isFollowingEnd: scroll.isFollowingEnd,
    readerAtEnd: scroll.readerAtEnd,
    leaveEnd: scroll.readerLeavesEnd,
    recordApplicationGeometry,
    forwardedGesture: reader.forwardedGesture,
    transcriptRef,
    scrollMessageToTop,
    programmaticScrollMarks: marks
  }
}
