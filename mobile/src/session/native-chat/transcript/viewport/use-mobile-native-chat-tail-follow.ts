import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Platform, type LayoutChangeEvent } from 'react-native'
import type { NativeChatTurnJournal } from '#shared/native-chat/transcript/turns/native-chat-turn-membership'
import { agentJournalSubmissionKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import type { MobileNativeChatRowToggle } from './mobile-native-chat-leave-tail-context'
import { forgetMobileNativeChatPlace } from './use-mobile-native-chat-place-keeper'
import { useMobileNativeChatPinnedTurn } from './use-mobile-native-chat-pinned-turn'
import { useMobileNativeChatRowToggle } from './use-mobile-native-chat-row-toggle'
import { useMobileNativeChatSendWithPin } from './use-mobile-native-chat-send-with-pin'
import {
  createMobileNativeChatTailViewport,
  type MobileNativeChatTailViewport
} from './mobile-native-chat-tail-viewport'

export const AT_TAIL_SLOP = 80

/** The page's list is anchored at its end, so it reports the reader's distance from it itself. */
function listReportsGestures(): boolean {
  return Platform.OS !== 'web'
}

/** Holds the first visible row in place when rows above it change. The header is not a row. */
const ANCHOR_BELOW_HEADER = { minIndexForVisible: 1 } as const
const ANCHOR_AT_FIRST_ROW = { minIndexForVisible: 0 } as const

export function mobileNativeChatRowAnchor(hasHeader: boolean): { minIndexForVisible: number } {
  return hasHeader ? ANCHOR_BELOW_HEADER : ANCHOR_AT_FIRST_ROW
}

/** The scroll metrics the tail reads; a native scroll event carries them. */
export type MobileScrollTailMetrics = {
  contentOffset: { y: number }
  contentSize: { height: number }
  layoutMeasurement: { height: number }
}

/** A scroll event as the tail reads it. */
type MobileScrollTailEvent = { nativeEvent: MobileScrollTailMetrics }

export function distanceFromTail(event: MobileScrollTailMetrics): number {
  const { contentOffset, contentSize, layoutMeasurement } = event
  return contentSize.height - (contentOffset.y + layoutMeasurement.height)
}

export function isAtTail(event: MobileScrollTailMetrics): boolean {
  return distanceFromTail(event) <= AT_TAIL_SLOP
}

export type MobileNativeChatListHandle = {
  scrollToOffset: (params: { animated: boolean; offset: number }) => void
  scrollToEnd: (params: { animated: boolean }) => void
  /** Lists that ease their own jumps; others jump. */
  easeToEnd?: () => void
  /** Lists that pin a sent message to the top note which row is newest before the send. */
  expectSentRow?: () => void
  /** Stop looking for a sent row after a failure or a scroll away from the end. */
  forgetSentRow?: () => void
  /** Cancel a pending pin or stop its glide at the current reading position. */
  keepPlaceOnSend?: () => void
  /** The pinned send was answered: its row may leave the chat, as when it goes to the queue. */
  sentRowAnswered?: (messageId?: string) => void
  /** Lists anchored at their end keep the reader's place only once it is noted. */
  notePlace?: () => void
  /** Lists that slide rows to their new places note where they are before a change, and return
   *  the element the rows scroll in. */
  markRows?: () => unknown
  /** Lists anchored at their end measure the reader's distance from it; others use the viewport's. */
  fromEnd?: () => number | null
}

export type MobileNativeChatTailFollow = {
  listProps: { ref: (list: MobileNativeChatListHandle | null) => void }
  pageListProps: {
    ref: (list: MobileNativeChatListHandle | null) => void
    isFollowing: () => boolean
    detachedByOpenRow: () => boolean
    onEndDistance: (fromEnd: number, byReader: boolean) => void
    onPlaceRestored: (scope: string) => void
    pinnedTurn: () => boolean
    onSendPinned: () => void
    onSentRowGone: (fromEnd: number) => void
    onLeaveTail: () => void
    onReturnToTail: () => void
    onLaidOut: () => void
  }
  showJumpToTail: boolean
  /** The reader scrolled up or opened a row; a message pinned by a send is not that. */
  readerAway: boolean
  pinToTail: (event?: LayoutChangeEvent) => void
  pinToTailAfterContentResize: (_width: number, height: number) => void
  jumpToTail: () => void
  /** Runs a send; once it lands, follows the tail unless the list pinned the sent row or the reader left. */
  sendWithPin: (send: () => Promise<boolean>) => Promise<boolean>
  onStructuredSendSettled: (clientMessageId: string) => void
  releaseFollow: () => void
  markRows: () => unknown
  /** Before the reader opens or closes text in a row; see MobileNativeChatLeaveTailContext. */
  onRowToggle: MobileNativeChatRowToggle
  beginUserScroll: () => void
  endUserDrag: (event: MobileScrollTailEvent) => void
  beginMomentum: () => void
  endMomentum: (event: MobileScrollTailEvent) => void
  scrollMayLoadEarlier: () => boolean
  recordScrollMetrics: (event: MobileScrollTailMetrics) => void
  /** The on-screen part of the list's end, for footer rows that pause work while scrolled away. */
  viewport: MobileNativeChatTailViewport
}

// Use one non-animated follower: competing animated endpoints drift backward during streaming.
// Reader gestures and explicit jumps own follow intent; correction metrics must not change it.
export function useMobileNativeChatTailFollow(args: {
  hasItems: boolean
  /** The chat shown; another one opens following unless the list puts back where the reader left it. */
  scopeKey: string
  /** The agent's turn runs; a pinned send holds the view until it settles. */
  turnLive?: boolean
  keepPlaceOnSend?: boolean
  turnJournal?: NativeChatTurnJournal | null
}): MobileNativeChatTailFollow {
  const { hasItems, scopeKey, turnLive = false, turnJournal, keepPlaceOnSend = false } = args
  const listRef = useRef<MobileNativeChatListHandle | null>(null)
  const [showJumpToTail, setShowJumpToTail] = useState(false)
  const [readerAway, setReaderAway] = useState(false)
  // Event handlers read intent at event time, before a re-render lands.
  const followingRef = useRef(true)
  const atTailRef = useRef(true)
  const readerLeftTailRef = useRef(false)
  const userScrollActiveRef = useRef(false)
  const userScrollSettleFrameRef = useRef<number | null>(null)
  const scopeKeyRef = useRef(scopeKey)
  const restoredScopeRef = useRef<string | null>(null)
  // The reader opened or closed a row, so the next layout decides whether they are at the end.
  const toggledRowRef = useRef(false)
  // Only an open row keeps the reader from the end: they never scrolled away from it.
  const detachedByOpenRowRef = useRef(false)

  const syncJumpToTail = useCallback(() => {
    setShowJumpToTail(!followingRef.current && !atTailRef.current)
  }, [])

  // Single writer, so the event-time ref and the render flag cannot disagree.
  const setFollowing = useCallback(
    (next: boolean) => {
      toggledRowRef.current = false
      detachedByOpenRowRef.current = false
      setReaderAway(!next)
      if (followingRef.current === next) {
        return
      }
      followingRef.current = next
      syncJumpToTail()
    },
    [syncJumpToTail]
  )
  const newestTurn = turnJournal?.latestTurn
  const pinned = useMobileNativeChatPinnedTurn(
    turnLive,
    newestTurn && (newestTurn.turn.state === 'running' ? null : newestTurn.itemId),
    useCallback(() => setFollowing(true), [setFollowing])
  )

  const setAtTail = useCallback(
    (next: boolean) => {
      if (atTailRef.current === next) {
        return
      }
      atTailRef.current = next
      syncJumpToTail()
    },
    [syncJumpToTail]
  )

  const attachList = useCallback((list: MobileNativeChatListHandle | null) => {
    listRef.current = list
  }, [])

  const markRows = useCallback(() => listRef.current?.markRows?.(), [])

  const [viewport] = useState(createMobileNativeChatTailViewport)

  const clearUserScrollSettle = useCallback(() => {
    if (userScrollSettleFrameRef.current !== null) {
      cancelAnimationFrame(userScrollSettleFrameRef.current)
      userScrollSettleFrameRef.current = null
    }
  }, [])

  // Before Orca scrolls to a row the reader asked for, so new rows cannot pull it away.
  const releaseFollow = useCallback(() => {
    clearUserScrollSettle()
    userScrollActiveRef.current = false
    setFollowing(false)
  }, [clearUserScrollSettle, setFollowing])

  const { onRowToggle, onLaidOut, detachedByOpenRow } = useMobileNativeChatRowToggle({
    listRef,
    viewport,
    pinned,
    followingRef,
    toggledRowRef,
    detachedByOpenRowRef,
    setFollowing,
    releaseFollow
  })

  const pinToTail = useCallback(
    (event?: LayoutChangeEvent) => {
      if (event) {
        viewport.laidOut(event.nativeEvent.layout.height)
      }
      if (followingRef.current && hasItems) {
        listRef.current?.scrollToEnd({ animated: false })
      }
    },
    [hasItems, viewport]
  )

  const pinToTailAfterContentResize = useCallback(
    (_width: number, height: number) => {
      viewport.contentResized(height)
      if (followingRef.current) {
        if (hasItems) {
          listRef.current?.scrollToOffset({ animated: false, offset: height })
        }
        return
      }
      // Growth below a reader who left the end sends no scroll event.
      const fromEnd = viewport.fromEnd()
      if (fromEnd !== null) {
        setAtTail(fromEnd <= AT_TAIL_SLOP)
      }
      onLaidOut()
    },
    [hasItems, onLaidOut, setAtTail, viewport]
  )

  const recordScrollMetrics = useCallback(
    (event: MobileScrollTailMetrics) => {
      viewport.record(event)
      if (listReportsGestures()) {
        setAtTail(isAtTail(event))
      }
    },
    [setAtTail, viewport]
  )

  // Detach even on one-point reader moves; programmatic corrections must not alter intent.
  const onEndDistance = useCallback(
    (fromEnd: number, byReader: boolean) => {
      pinned.sawEnd(fromEnd, byReader)
      setAtTail(fromEnd <= AT_TAIL_SLOP)
      if (byReader) {
        readerLeftTailRef.current = fromEnd > AT_TAIL_SLOP
        setFollowing(fromEnd <= 1 && !pinned.active())
        setReaderAway(fromEnd > 1)
      }
    },
    [pinned, setAtTail, setFollowing]
  )

  const followTail = useCallback(
    (eased = false) => {
      clearUserScrollSettle()
      userScrollActiveRef.current = false
      pinned.clear()
      setAtTail(true)
      setFollowing(true)
      const list = listRef.current
      if (eased && list?.easeToEnd && hasItems) {
        list.easeToEnd()
      } else {
        pinToTail()
      }
    },
    [clearUserScrollSettle, hasItems, pinned, pinToTail, setAtTail, setFollowing]
  )

  // The reader chose the tail (send, jump to latest), even while the chat's rows are still loading.
  const jumpToTail = useCallback(() => {
    forgetMobileNativeChatPlace(scopeKeyRef.current)
    followTail(true)
  }, [followTail])

  // Watch a departure during the send separately from a send that started further up.
  const watchReaderLeaving = useCallback(() => {
    if (!atTailRef.current) {
      return () => false
    }
    readerLeftTailRef.current = false
    return () => readerLeftTailRef.current && !atTailRef.current
  }, [])
  const { sendWithPin, notePinned, chatChanged } = useMobileNativeChatSendWithPin({
    listRef,
    pinned,
    jumpToTail,
    watchReaderLeaving,
    shouldKeepPlace: useCallback(() => keepPlaceOnSend && !followingRef.current, [keepPlaceOnSend])
  })

  // The receipt belongs to the actual send, which may have waited offline.
  const onStructuredSendSettled = useCallback((clientMessageId: string) => {
    listRef.current?.sentRowAnswered?.(agentJournalSubmissionKey(clientMessageId))
  }, [])

  const onSendPinned = useCallback(() => {
    forgetMobileNativeChatPlace(scopeKeyRef.current)
    clearUserScrollSettle()
    userScrollActiveRef.current = false
    pinned.pin()
    notePinned()
    setFollowing(false)
    setReaderAway(false)
  }, [clearUserScrollSettle, notePinned, pinned, setFollowing])

  // Nothing is pinned any more, so a reader left at the end follows it again.
  const onSentRowGone = useCallback(
    (fromEnd: number) => {
      onEndDistance(fromEnd, false)
      pinned.release()
    },
    [onEndDistance, pinned]
  )

  const beginUserScroll = useCallback(() => {
    clearUserScrollSettle()
    userScrollActiveRef.current = true
    setFollowing(false)
  }, [clearUserScrollSettle, setFollowing])

  const finishUserScroll = useCallback(
    (finishedAtTail: boolean) => {
      if (!userScrollActiveRef.current) {
        return
      }
      clearUserScrollSettle()
      userScrollActiveRef.current = false
      setAtTail(finishedAtTail)
      setFollowing(finishedAtTail)
      if (finishedAtTail) {
        pinToTail()
      }
    },
    [clearUserScrollSettle, pinToTail, setAtTail, setFollowing]
  )

  const endUserDrag = useCallback(
    (event: MobileScrollTailEvent) => {
      if (!userScrollActiveRef.current) {
        return
      }
      clearUserScrollSettle()
      const releasedAtTail = isAtTail(event.nativeEvent)
      userScrollSettleFrameRef.current = requestAnimationFrame(() => {
        userScrollSettleFrameRef.current = null
        finishUserScroll(releasedAtTail)
      })
    },
    [clearUserScrollSettle, finishUserScroll]
  )

  const beginMomentum = useCallback(() => {
    if (userScrollActiveRef.current) {
      clearUserScrollSettle()
    }
  }, [clearUserScrollSettle])

  const endMomentum = useCallback(
    (event: MobileScrollTailEvent) => finishUserScroll(isAtTail(event.nativeEvent)),
    [finishUserScroll]
  )

  const scrollMayLoadEarlier = useCallback(
    () => listReportsGestures() && userScrollActiveRef.current,
    []
  )

  const isFollowing = useCallback(() => followingRef.current, [])

  // The list commits before this view's chat-change effect, so the scope says which chat it restored.
  const onPlaceRestored = useCallback(
    (scope: string) => {
      restoredScopeRef.current = scope
      clearUserScrollSettle()
      userScrollActiveRef.current = false
      setFollowing(false)
    },
    [clearUserScrollSettle, setFollowing]
  )

  // Reset before paint on chat changes so a mounted view cannot expose the previous reader position.
  useLayoutEffect(() => {
    if (scopeKeyRef.current === scopeKey) {
      return
    }
    scopeKeyRef.current = scopeKey
    viewport.reset()
    pinned.clear()
    chatChanged()
    const restored = restoredScopeRef.current === scopeKey
    restoredScopeRef.current = null
    // Rows still loading keep the chat's saved place, for the list to put back once they draw.
    if (!restored) {
      followTail()
    }
  }, [scopeKey, chatChanged, followTail, pinned, viewport])

  useEffect(() => clearUserScrollSettle, [clearUserScrollSettle])

  return {
    listProps: { ref: attachList },
    pageListProps: {
      ref: attachList,
      isFollowing,
      detachedByOpenRow,
      onEndDistance,
      onPlaceRestored,
      pinnedTurn: pinned.active,
      onSendPinned,
      onSentRowGone,
      onLeaveTail: releaseFollow,
      onReturnToTail: jumpToTail,
      onLaidOut
    },
    showJumpToTail,
    readerAway,
    pinToTail,
    pinToTailAfterContentResize,
    jumpToTail,
    sendWithPin,
    onStructuredSendSettled,
    releaseFollow,
    markRows,
    onRowToggle,
    beginUserScroll,
    endUserDrag,
    beginMomentum,
    endMomentum,
    scrollMayLoadEarlier,
    recordScrollMetrics,
    viewport
  }
}
