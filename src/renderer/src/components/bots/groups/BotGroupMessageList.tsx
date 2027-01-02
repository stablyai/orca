import {
  Fragment,
  useCallback,
  useEffect,
  useEffectEvent,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef
} from 'react'
import type { VirtualItem, Virtualizer } from '@tanstack/react-virtual'
import { useWindowedVirtualizer } from '@/lib/list-interaction/use-windowed-command-virtualizer'
import {
  createLiveScrollToFn,
  isRowAboveReader,
  markLayoutCommitted,
  readerMovedBeforeCommit,
  readerScrollOffset,
  UNSEEN_SCROLL_PX
} from '@/lib/list-interaction/virtualized-scrolling/live-scroll-adjustment'
import type { ProgrammaticScrollMarks } from '@/lib/list-interaction/virtualized-scrolling/programmatic-scroll-marks'
import type { BotGroup } from '#shared/bots/groups/bot-group'
import type { NativeChatMessage } from '#shared/native-chat/native-chat-types'
import { MessageRow } from '../../native-chat/messages/rows/NativeChatMessageRow'
import {
  geometryOf,
  type ScrollGeometry
} from '@/components/native-chat/viewport/scroll/native-chat-autoscroll'
import { measureNativeChatRowElement } from '../../native-chat/viewport/virtualization/use-native-chat-kept-row-sizes'
import { useNativeChatRowMeasure } from '../../native-chat/viewport/virtualization/use-native-chat-row-measure'
import { useNativeChatScrollMargin } from '../../native-chat/viewport/virtualization/use-native-chat-scroll-margin'
import { useNativeChatViewMemory } from '../../native-chat/pane/ownership/native-chat-view-memory'
import type { BotGroupRoomLinks } from './use-bot-group-room-links'
import type { useBotGroupFileContexts } from './BotGroupTranscriptOwner'
import type { BotGroupSession } from './BotGroupSessionReader'
import type { BotGroupTranscriptRows } from './bot-group-transcript-rows'
import { BotGroupPeerAsk } from './BotGroupPeerAsk'
import { BotGroupPeerRequestLine } from './BotGroupPeerRequestLine'
import { useBotGroupMessageRange } from './use-bot-group-message-range'
import { BotGroupTurn } from './BotGroupTurn'
import { botGroupRowHolds, type BotGroupRoomRow } from '#shared/bots/groups/bot-group-room-order'
import { settledBotGroupAsks } from '#shared/bots/groups/bot-group-settled-asks'
import { BotGroupQuotedQuestion } from './BotGroupQuotedQuestion'
import type { Bot } from '#shared/bot-types'
import { resolveRemoteMemberInCatalog } from '#shared/bots/groups/bot-group-roster'
import { BotGroupRemoteAsk } from './BotGroupRemoteAsk'
import { BotGroupUnaskedLine } from './BotGroupUnaskedLine'

const BOT_GROUP_WINDOW_OVERSCAN = 6

type TimelineMessage = BotGroupRoomRow
type BotGroupReadingAnchor =
  | { atEnd: true }
  | { atEnd: false; row: string; offsetInRow: number; rowSize: number }
type BotGroupFileContexts = ReturnType<typeof useBotGroupFileContexts>
type BotGroupFileContext = BotGroupFileContexts extends ReadonlyMap<string, infer V> ? V : never

/** A line posted again further down is another row, so the reading position does not follow it. */
const rowKey = ({ id, sequence }: TimelineMessage) => `${id}@${sequence}`

function groupRestoreTarget(
  pending: Extract<BotGroupReadingAnchor, { atEnd: false }>,
  row: VirtualItem,
  virtualizer: Virtualizer<HTMLDivElement, Element>
) {
  const measured = virtualizer.itemSizeCache.has(pending.row)
  // Keep a loading visual on screen, but let a genuinely shorter revision settle.
  const loading =
    pending.offsetInRow >= row.size &&
    (!measured ||
      virtualizer.elementsCache
        .get(pending.row)
        ?.querySelector('[data-native-chat-visual-loading]'))
  const offset = loading
    ? Math.max(0, pending.offsetInRow + row.size - pending.rowSize)
    : pending.offsetInRow
  return { target: Math.max(0, row.start + offset), ready: measured && !loading }
}

function watchGroupRestore(viewport: HTMLElement, restore: () => void) {
  const size = new ResizeObserver(restore)
  size.observe(viewport)
  // A visual can finish at its placeholder height. Retry after row measurements, even then.
  const loading = new MutationObserver(() => {
    size.unobserve(viewport)
    size.observe(viewport)
  })
  loading.observe(viewport, { subtree: true, attributeFilter: ['data-native-chat-visual-loading'] })
  return () => {
    size.disconnect()
    loading.disconnect()
  }
}

export function BotGroupMessageList({
  messages,
  members,
  hostId,
  groupId,
  threadId,
  tabId,
  isVisible,
  findActive,
  scrollRef,
  programmaticScrollMarks,
  isFollowingEnd,
  readerAtEnd,
  leaveEnd,
  showLatest,
  repinIfFollowing,
  recordApplicationGeometry,
  ownerRows,
  roomContext,
  fileContexts,
  roomLinks,
  roomRows,
  sessions,
  onStop,
  onReply,
  revealRef,
  cancelRestoreRef,
  scrollMessageToTop,
  unaskedOwnerIds
}: {
  messages: readonly TimelineMessage[]
  members: readonly Bot[]
  hostId: BotGroup['hostId']
  groupId: string
  threadId: string | undefined
  tabId: string
  isVisible: boolean
  findActive: boolean
  scrollRef: React.RefObject<HTMLDivElement | null>
  programmaticScrollMarks: ProgrammaticScrollMarks
  isFollowingEnd: () => boolean
  readerAtEnd: () => boolean
  leaveEnd: () => void
  /** Set while a notification click waits for the newest posts instead of the saved position. */
  showLatest: (() => void) | null
  repinIfFollowing: () => void
  recordApplicationGeometry: (geometry: ScrollGeometry) => void
  ownerRows: ReadonlyMap<string, NativeChatMessage>
  roomContext: BotGroupFileContext | null
  fileContexts: ReadonlyMap<string, BotGroupFileContext>
  roomLinks: BotGroupRoomLinks
  roomRows: BotGroupTranscriptRows
  sessions: ReadonlyMap<string, BotGroupSession>
  onStop: (botId?: string) => void
  onReply: (botId: string) => void
  /** Scrolls to a loaded message's row, or its turn's, drawn or not; false when it is not loaded. */
  revealRef: React.Ref<(messageId: string) => boolean>
  /** Cancels a clamped saved-position restore once the reader scrolls. */
  cancelRestoreRef?: React.Ref<() => void>
  scrollMessageToTop: (row: HTMLElement, edge?: 'start' | 'end', inset?: number) => void
  /** Owner posts whose stored turns and remote asks are both empty. */
  unaskedOwnerIds: ReadonlySet<string>
}): React.JSX.Element {
  const virtualizerScrollOffset = useRef<(() => number | null | undefined) | null>(null)
  const { scrollMargin, sizerRef } = useNativeChatScrollMargin({
    scrollRef,
    isVisible,
    programmaticScrollMarks,
    scrollOffset: virtualizerScrollOffset
  })
  const getItemKey = useCallback(
    (index: number) => (messages[index] ? rowKey(messages[index]) : index),
    [messages]
  )
  const settledAsks = useMemo(() => settledBotGroupAsks(messages), [messages])
  const estimateSize = useCallback(
    (index: number) => {
      const message = messages[index]
      if (!message) {
        return 140
      }
      if (settledAsks.has(message.id)) {
        return 66
      }
      return 120 + message.turns.length * 180 + (message.remoteAsks?.length ?? 0) * 80
    },
    [messages, settledAsks]
  )
  const rangeExtractor = useBotGroupMessageRange(messages, scrollRef, isVisible, findActive)
  const restoredAnchorKeyRef = useRef<string | null>(null)
  const scrollToFn = useMemo(
    () =>
      createLiveScrollToFn(programmaticScrollMarks, (element) =>
        recordApplicationGeometry(geometryOf(element))
      ),
    [programmaticScrollMarks, recordApplicationGeometry]
  )
  const { virtualizer, virtualItems, totalSize } = useWindowedVirtualizer(
    {
      count: messages.length,
      getScrollElement: () => scrollRef.current,
      estimateSize,
      getItemKey,
      measureElement: measureNativeChatRowElement,
      rangeExtractor,
      overscan: BOT_GROUP_WINDOW_OVERSCAN,
      gap: 0,
      scrollMargin,
      useCachedMeasurements: !isVisible,
      anchorTo: 'end',
      followOnAppend: false,
      scrollEndThreshold: -1,
      scrollToFn
    },
    (item, _delta, instance) => {
      // Do not shift scrollTop when the restored anchor row first measures above the fold.
      if (
        restoredAnchorKeyRef.current !== null &&
        String(item.key) === restoredAnchorKeyRef.current
      ) {
        restoredAnchorKeyRef.current = null
        return false
      }
      // The follow policy pins the end; a correction from the virtualizer's older offset would undo that.
      if (isFollowingEnd()) {
        return false
      }
      if (readerMovedBeforeCommit(instance)) {
        return false
      }
      const firstMeasure = !instance.itemSizeCache.has(item.key)
      return firstMeasure
        ? item.start < readerScrollOffset(instance)
        : isRowAboveReader(item, instance)
    }
  )
  useLayoutEffect(() => markLayoutCommitted(virtualizer))
  useLayoutEffect(() => {
    virtualizerScrollOffset.current = () => virtualizer.scrollOffset
  }, [virtualizer])
  // Re-pin following readers when same-frame shrink+grow swaps leave totalSize changed.
  useLayoutEffect(() => {
    if (isVisible) {
      repinIfFollowing()
    }
  }, [isVisible, repinIfFollowing, totalSize])

  // Anchor reading position by message id + row offset so remounting with estimated row heights lands on the exact row.
  const { saved: savedReadingAnchor, write: writeReadingAnchor } =
    useNativeChatViewMemory<BotGroupReadingAnchor>('bot-group-reading-anchor')
  const pendingRestoreRef = useRef(savedReadingAnchor?.atEnd === false ? savedReadingAnchor : null)
  const pendingIndexRef = useRef(-1)
  const stopWatchingRef = useRef<(() => void) | null>(null)
  const latestAnchorRef = useRef<BotGroupReadingAnchor>({ atEnd: true })
  const cancelPendingRestore = useCallback(() => {
    pendingRestoreRef.current = null
    restoredAnchorKeyRef.current = null
    stopWatchingRef.current?.()
    stopWatchingRef.current = null
  }, [])

  // Keep the last reading position even if the scroller detaches before unmount cleanup.
  const captureReadingPosition = useEffectEvent((scrollTop: number) => {
    const anchor = readerAtEnd() ? undefined : virtualizer.getVirtualItemForOffset(scrollTop)
    const message = anchor && messages[anchor.index]
    latestAnchorRef.current =
      anchor && message
        ? {
            atEnd: false,
            row: rowKey(message),
            rowSize: anchor.size,
            offsetInRow: Math.max(0, scrollTop - anchor.start)
          }
        : { atEnd: true }
  })
  useEffect(() => {
    const element = scrollRef.current
    if (!element || !isVisible) {
      return
    }
    const capture = (): void => captureReadingPosition(element.scrollTop)
    element.addEventListener('scroll', capture, { passive: true })
    return () => element.removeEventListener('scroll', capture)
  }, [isVisible, scrollRef])

  const viewport = isVisible ? virtualizer.scrollElement : null
  useEffect(() => {
    if (showLatest && viewport && messages.length > 0) {
      cancelPendingRestore()
      showLatest()
    }
  }, [cancelPendingRestore, messages.length, showLatest, viewport])

  // The browser can clamp a saved offset until the row and its visual have measured.
  const restoreReadingPosition = useEffectEvent(() => {
    const pending = pendingRestoreRef.current
    if (!pending || !viewport || messages.length === 0 || showLatest) {
      return
    }
    if (getItemKey(pendingIndexRef.current) !== pending.row) {
      pendingIndexRef.current = messages.findIndex((message) => rowKey(message) === pending.row)
    }
    const index = pendingIndexRef.current
    if (index === -1) {
      cancelPendingRestore()
      return
    }
    // Row refs can change sizes after render. Refresh starts before reading the unclamped offset.
    virtualizer.getVirtualItems()
    const row = virtualizer.measurementsCache[index]
    if (!row) {
      return
    }
    leaveEnd()
    const { target, ready } = groupRestoreTarget(pending, row, virtualizer)
    restoredAnchorKeyRef.current = ready ? null : pending.row
    scrollToFn(target, {}, virtualizer)
    if (ready && Math.abs(viewport.scrollTop - target) <= UNSEEN_SCROLL_PX) {
      latestAnchorRef.current = pending
      cancelPendingRestore()
    }
  })
  useLayoutEffect(() => {
    restoreReadingPosition()
    // Resizing a row can change the first visible message without a scroll event.
    if (viewport && !isFollowingEnd()) {
      captureReadingPosition(viewport.scrollTop)
    }
  }, [isFollowingEnd, messages, scrollMargin, showLatest, totalSize, viewport, virtualItems])

  // A taller viewport can clamp the same position without changing any measured row.
  useEffect(() => {
    if (!pendingRestoreRef.current || !viewport || typeof ResizeObserver === 'undefined') {
      return
    }
    stopWatchingRef.current = watchGroupRestore(viewport, () => restoreReadingPosition())
    return stopWatchingRef.current
  }, [viewport])

  useEffect(
    () => () => {
      writeReadingAnchor(pendingRestoreRef.current ?? latestAnchorRef.current)
    },
    [writeReadingAnchor]
  )
  useImperativeHandle(cancelRestoreRef, () => cancelPendingRestore, [cancelPendingRestore])
  const measureRow = useNativeChatRowMeasure(virtualizer, isVisible)
  useImperativeHandle(
    revealRef,
    () => (messageId: string) => {
      const index = messages.findIndex((message) => botGroupRowHolds(message, messageId))
      if (index === -1) {
        return false
      }
      cancelPendingRestore()
      leaveEnd()
      virtualizer.scrollToIndex(index, {
        align: 'start',
        onSettled: (reached) => {
          // Drawn after that scroll, the row itself knows the header it must clear.
          const row = scrollRef.current?.querySelector<HTMLElement>(
            `[data-native-chat-message-id="${CSS.escape(messageId)}"]`
          )
          if (reached && row) {
            scrollMessageToTop(row)
          }
        }
      })
      return true
    },
    [cancelPendingRestore, leaveEnd, messages, scrollMessageToTop, scrollRef, virtualizer]
  )

  return (
    <div ref={sizerRef} data-bot-group-window className="relative w-full">
      {virtualItems.map((item, position) => {
        const message = messages[item.index]
        if (!message) {
          return null
        }
        const line =
          message.author.kind === 'bot' && message.turns.length === 1 ? message : undefined
        const isPeerAsk = line?.requester?.answerFolds === true
        const previousEnd = virtualItems[position - 1]?.end ?? scrollMargin
        const turns = message.turns.map((turn) => (
          <BotGroupTurn
            key={turn.operationId}
            hostId={hostId}
            groupId={groupId}
            threadId={threadId}
            turn={turn}
            line={isPeerAsk ? undefined : line}
            tabId={tabId}
            isVisible={isVisible}
            files={fileContexts.get(turn.botId) ?? null}
            roomLinks={roomLinks}
            roomRows={roomRows}
            session={sessions.get(turn.sessionId)}
            onStop={onStop}
            onReply={onReply}
            scrollMessageToTop={scrollMessageToTop}
          />
        ))
        return (
          <Fragment key={item.key}>
            <div aria-hidden style={{ height: Math.max(0, item.start - previousEnd) }} />
            <div data-index={item.index} ref={measureRow} className="w-full">
              <div
                className={
                  item.index < messages.length - 1
                    ? 'space-y-5 pb-6 empty:hidden'
                    : 'space-y-5 empty:hidden'
                }
              >
                {message.detached ? null : ownerRows.has(message.id) ? (
                  <MessageRow
                    message={ownerRows.get(message.id)!}
                    expandSignal={false}
                    structuredAttachments
                    runtimeContext={roomContext?.runtimeContext ?? null}
                    onScrollMessageToTop={scrollMessageToTop}
                  />
                ) : line ? null : (
                  <BotGroupPeerRequestLine message={message} />
                )}
                {isPeerAsk ? (
                  <BotGroupPeerAsk
                    message={message}
                    settled={settledAsks.has(message.id)}
                    findActive={findActive}
                    readerAtEnd={readerAtEnd}
                  >
                    {turns}
                  </BotGroupPeerAsk>
                ) : (
                  turns
                )}
                {message.remoteAsks?.map((ask) => (
                  <BotGroupRemoteAsk
                    key={ask.requestId}
                    ask={ask}
                    bot={resolveRemoteMemberInCatalog({ hostId }, ask, members)}
                  >
                    {message.question && roomLinks.openQuestion ? (
                      <BotGroupQuotedQuestion
                        question={message.question}
                        onOpen={roomLinks.openQuestion}
                      />
                    ) : null}
                  </BotGroupRemoteAsk>
                ))}
                {unaskedOwnerIds.has(message.id) ? <BotGroupUnaskedLine /> : null}
              </div>
            </div>
          </Fragment>
        )
      })}
      <div
        aria-hidden
        style={{
          height: Math.max(
            0,
            totalSize - ((virtualItems.at(-1)?.end ?? scrollMargin) - scrollMargin)
          )
        }}
      />
    </div>
  )
}
