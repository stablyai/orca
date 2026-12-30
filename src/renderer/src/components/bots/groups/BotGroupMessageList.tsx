import {
  Fragment,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef
} from 'react'
import { useWindowedVirtualizer } from '@/lib/list-interaction/use-windowed-command-virtualizer'
import {
  createLiveScrollToFn,
  hasUnseenScroll,
  isLayoutCommitted,
  isRowAboveReader,
  markLayoutCommitted,
  readerScrollOffset,
  UNSEEN_SCROLL_PX
} from '@/lib/list-interaction/virtualized-scrolling/live-scroll-adjustment'
import type { ProgrammaticScrollMarks } from '@/lib/list-interaction/virtualized-scrolling/programmatic-scroll-marks'
import type { BotGroup } from '../../../../../shared/bots/groups/bot-group'
import type { NativeChatMessage } from '../../../../../shared/native-chat/native-chat-types'
import { MessageRow } from '../../native-chat/messages/rows/NativeChatMessageRow'
import {
  geometryOf,
  type ScrollGeometry
} from '../../native-chat/viewport/scroll/native-chat-autoscroll'
import { measureNativeChatRowElement } from '../../native-chat/viewport/virtualization/use-native-chat-kept-row-sizes'
import { useNativeChatRowMeasure } from '../../native-chat/viewport/virtualization/use-native-chat-row-measure'
import { useNativeChatScrollMargin } from '../../native-chat/viewport/virtualization/use-native-chat-scroll-margin'
import { useNativeChatViewMemory } from '../../native-chat/pane/ownership/native-chat-view-memory'
import type { BotGroupRoomLinks } from './use-bot-group-room-links'
import type { useBotGroupFileContexts } from './BotGroupTranscriptOwner'
import type { BotGroupSession } from './BotGroupSessionReader'
import type { BotGroupTranscriptRows } from './bot-group-transcript-rows'
import { BotGroupPeerRequestLine } from './BotGroupPeerRequestLine'
import { useBotGroupMessageRange } from './use-bot-group-message-range'
import { BotGroupTurn } from './BotGroupTurn'
import { botGroupRowHolds, type BotGroupRoomRow } from '#shared/bots/groups/bot-group-room-order'
import { BotGroupQuotedQuestion } from './BotGroupQuotedQuestion'
import type { Bot } from '#shared/bot-types'
import { resolveRemoteMemberInCatalog } from '#shared/bots/groups/bot-group-roster'
import { BotGroupRemoteAsk } from './BotGroupRemoteAsk'
import { BotGroupUnaskedLine } from './BotGroupUnaskedLine'

const BOT_GROUP_WINDOW_OVERSCAN = 6

type TimelineMessage = BotGroupRoomRow
type BotGroupReadingAnchor = { atEnd: true } | { atEnd: false; row: string; offsetInRow: number }
type BotGroupFileContexts = ReturnType<typeof useBotGroupFileContexts>
type BotGroupFileContext = BotGroupFileContexts extends ReadonlyMap<string, infer V> ? V : never

/** A line posted again further down is another row, so the reading position does not follow it. */
const rowKey = ({ id, sequence }: TimelineMessage) => `${id}@${sequence}`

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
  const sizerNodeRef = useRef<HTMLDivElement | null>(null)
  const setSizerNode = useCallback(
    (node: HTMLDivElement | null) => {
      sizerNodeRef.current = node
      sizerRef(node)
    },
    [sizerRef]
  )
  const getItemKey = useCallback(
    (index: number) => (messages[index] ? rowKey(messages[index]) : index),
    [messages]
  )
  const estimateSize = useCallback(
    (index: number) => {
      const message = messages[index]
      if (!message) {
        return 140
      }
      return 120 + message.turns.length * 180 + (message.remoteAsks?.length ?? 0) * 80
    },
    [messages]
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
      if (!isLayoutCommitted(instance) && hasUnseenScroll(instance)) {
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
    if (!isVisible || !isFollowingEnd()) {
      return
    }
    repinIfFollowing()
  }, [isFollowingEnd, isVisible, repinIfFollowing, totalSize])

  // Anchor reading position by message id + row offset so remounting with estimated row heights lands on the exact row.
  const { saved: savedReadingAnchor, write: writeReadingAnchor } =
    useNativeChatViewMemory<BotGroupReadingAnchor>('bot-group-reading-anchor')
  const restoredAnchorRef = useRef(false)
  const pendingRestoreRef = useRef<Extract<BotGroupReadingAnchor, { atEnd: false }> | null>(null)
  const restoreObserverRef = useRef<ResizeObserver | null>(null)
  const latestAnchorRef = useRef<BotGroupReadingAnchor>({ atEnd: true })
  const latestMessagesRef = useRef(messages)
  const latestVirtualizerRef = useRef(virtualizer)
  useLayoutEffect(() => {
    latestMessagesRef.current = messages
    latestVirtualizerRef.current = virtualizer
  }, [messages, virtualizer])

  const stopRestoreObserver = useCallback(() => {
    restoreObserverRef.current?.disconnect()
    restoreObserverRef.current = null
  }, [])
  const cancelPendingRestore = useCallback(() => {
    pendingRestoreRef.current = null
    stopRestoreObserver()
  }, [stopRestoreObserver])

  // Restore only once the virtualizer itself has attached its scrollElement (after commit 2's
  // layout effect); before attachment measurements are not ready.
  const attachedScrollElement = virtualizer.scrollElement
  const applyPendingRestore = useCallback(() => {
    const pending = pendingRestoreRef.current
    const element = scrollRef.current
    if (!pending || !isVisible || !attachedScrollElement || !element) {
      return
    }
    const index = latestMessagesRef.current.findIndex((message) => rowKey(message) === pending.row)
    if (index === -1) {
      cancelPendingRestore()
      return
    }
    // Use unclamped measurement start so a short transcript stays pending instead of completing early.
    const start = latestVirtualizerRef.current.measurementsCache[index]?.start
    if (start === undefined) {
      return
    }
    leaveEnd()
    restoredAnchorKeyRef.current = pending.row
    const target = Math.max(0, start + pending.offsetInRow)
    const previous = element.scrollTop
    element.scrollTop = target
    if (element.scrollTop !== previous) {
      programmaticScrollMarks.mark(element.scrollTop)
      recordApplicationGeometry(geometryOf(element))
    }
    latestAnchorRef.current = pending
    if (Math.abs(element.scrollTop - target) <= UNSEEN_SCROLL_PX) {
      cancelPendingRestore()
    }
  }, [
    attachedScrollElement,
    cancelPendingRestore,
    isVisible,
    leaveEnd,
    programmaticScrollMarks,
    recordApplicationGeometry,
    scrollRef
  ])
  const watchPendingRestore = useCallback(() => {
    stopRestoreObserver()
    const element = scrollRef.current
    if (
      !pendingRestoreRef.current ||
      !isVisible ||
      !element ||
      typeof ResizeObserver === 'undefined'
    ) {
      return
    }
    const observer = new ResizeObserver(applyPendingRestore)
    observer.observe(element)
    const sizer = sizerNodeRef.current
    if (sizer) {
      observer.observe(sizer)
      if (sizer.parentElement) {
        observer.observe(sizer.parentElement)
      }
    }
    restoreObserverRef.current = observer
  }, [applyPendingRestore, isVisible, scrollRef, stopRestoreObserver])

  // Track the current row anchor on scroll in a ref (zero view-memory writes during scroll) so
  // unmount cleanup never depends on ancestor scrollRef.current still being attached in React 19.
  useEffect(() => {
    const element = scrollRef.current
    if (!element || !isVisible) {
      return
    }
    const capture = (): void => {
      // Clamped scroll events emitted while restoring must not replace the saved reading position.
      if (pendingRestoreRef.current) {
        return
      }
      if (readerAtEnd()) {
        latestAnchorRef.current = { atEnd: true }
        return
      }
      const scrollTop = element.scrollTop
      const anchor = latestVirtualizerRef.current.getVirtualItemForOffset(scrollTop)
      const message = anchor ? latestMessagesRef.current[anchor.index] : undefined
      latestAnchorRef.current =
        anchor && message
          ? {
              atEnd: false,
              row: rowKey(message),
              offsetInRow: Math.max(0, scrollTop - anchor.start)
            }
          : { atEnd: true }
    }
    element.addEventListener('scroll', capture, { passive: true })
    return () => {
      element.removeEventListener('scroll', capture)
    }
  }, [isVisible, readerAtEnd, scrollRef])

  useEffect(() => {
    if (showLatest && isVisible && attachedScrollElement && messages.length > 0) {
      restoredAnchorRef.current = true
      cancelPendingRestore()
      showLatest()
    }
  }, [attachedScrollElement, cancelPendingRestore, isVisible, messages.length, showLatest])
  useEffect(() => {
    if (restoredAnchorRef.current || !isVisible || messages.length === 0) {
      return
    }
    if (!attachedScrollElement || !scrollRef.current) {
      return
    }
    restoredAnchorRef.current = true
    if (!savedReadingAnchor || savedReadingAnchor.atEnd) {
      return
    }
    pendingRestoreRef.current = savedReadingAnchor
    latestAnchorRef.current = savedReadingAnchor
    applyPendingRestore()
    watchPendingRestore()
  }, [
    applyPendingRestore,
    attachedScrollElement,
    isVisible,
    messages.length,
    savedReadingAnchor,
    scrollRef,
    watchPendingRestore
  ])
  useLayoutEffect(() => {
    if (!isVisible || !pendingRestoreRef.current) {
      return
    }
    applyPendingRestore()
  }, [applyPendingRestore, isVisible, messages, scrollMargin, totalSize])
  useEffect(() => {
    if (isVisible && pendingRestoreRef.current) {
      watchPendingRestore()
    }
    return stopRestoreObserver
  }, [isVisible, stopRestoreObserver, watchPendingRestore])

  useEffect(
    () => () => {
      stopRestoreObserver()
      writeReadingAnchor(latestAnchorRef.current)
    },
    [stopRestoreObserver, writeReadingAnchor]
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
    <div ref={setSizerNode} data-bot-group-window className="relative w-full">
      {virtualItems.map((item, position) => {
        const message = messages[item.index]
        if (!message) {
          return null
        }
        const line =
          message.author.kind === 'bot' && message.turns.length === 1 ? message : undefined
        const previousEnd = virtualItems[position - 1]?.end ?? scrollMargin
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
                {message.turns.map((turn) => (
                  <BotGroupTurn
                    key={turn.operationId}
                    hostId={hostId}
                    groupId={groupId}
                    threadId={threadId}
                    turn={turn}
                    line={line}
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
                ))}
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
