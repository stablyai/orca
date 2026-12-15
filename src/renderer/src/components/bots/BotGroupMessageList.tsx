import {
  Fragment,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useSyncExternalStore
} from 'react'
import { defaultRangeExtractor, elementScroll, type Range } from '@tanstack/react-virtual'
import { useWindowedVirtualizer } from '@/lib/list-interaction/use-windowed-command-virtualizer'
import type { ProgrammaticScrollMarks } from '@/lib/list-interaction/virtualized-scrolling/programmatic-scroll-marks'
import type { BotGroup, BotGroupMessage } from '../../../../shared/bots/bot-group'
import type { NativeChatMessage } from '../../../../shared/native-chat/native-chat-types'
import { MessageRow } from '../native-chat/messages/rows/NativeChatMessageRow'
import { measureNativeChatRowElement } from '../native-chat/viewport/virtualization/use-native-chat-kept-row-sizes'
import { useNativeChatRowMeasure } from '../native-chat/viewport/virtualization/use-native-chat-row-measure'
import { useNativeChatScrollMargin } from '../native-chat/viewport/virtualization/use-native-chat-scroll-margin'
import { useNativeChatViewDisconnect } from '../native-chat/pane/ownership/use-native-chat-view-disconnect'
import { useNativeChatViewMemory } from '../native-chat/pane/ownership/native-chat-view-memory'
import type { BotGroupRoomLinks } from './use-bot-group-room-links'
import type { useBotGroupFileContexts } from './BotGroupTranscriptOwner'
import type { BotGroupSession } from './BotGroupSessionReader'
import type { BotGroupTranscriptRows } from './bot-group-transcript-rows'
import { BotGroupPeerRequestLine } from './BotGroupPeerRequestLine'
import { BotGroupTurn } from './BotGroupTurn'
import { botGroupRowsToMount } from './bot-group-preload'
import { BotGroupRemoteAsk } from './BotGroupRemoteAsk'

const BOT_GROUP_WINDOW_OVERSCAN = 6

type TimelineMessage = BotGroupMessage & { detached?: true }
type BotGroupReadingAnchor =
  | { atEnd: true }
  | { atEnd: false; messageId: string; offsetInRow: number }
type BotGroupFileContexts = ReturnType<typeof useBotGroupFileContexts>
type BotGroupFileContext = BotGroupFileContexts extends ReadonlyMap<string, infer V> ? V : never

export function BotGroupMessageList({
  messages,
  hostId,
  groupId,
  threadId,
  tabId,
  isVisible,
  findActive,
  quotedMessageId,
  scrollRef,
  programmaticScrollMarks,
  readerAtEnd,
  isFollowingEnd,
  cancelRestoreRef,
  leaveEnd,
  ownerRows,
  roomContext,
  fileContexts,
  roomLinks,
  roomRows,
  sessions,
  onStop,
  onReply,
  scrollMessageToTop
}: {
  messages: readonly TimelineMessage[]
  hostId: BotGroup['hostId']
  groupId: string
  threadId: string | undefined
  tabId: string
  isVisible: boolean
  findActive: boolean
  quotedMessageId: string | undefined
  scrollRef: React.RefObject<HTMLDivElement | null>
  programmaticScrollMarks: ProgrammaticScrollMarks
  readerAtEnd: () => boolean
  isFollowingEnd: () => boolean
  cancelRestoreRef: React.RefObject<(() => void) | null>
  leaveEnd: () => void
  ownerRows: ReadonlyMap<string, NativeChatMessage>
  roomContext: BotGroupFileContext | null
  fileContexts: ReadonlyMap<string, BotGroupFileContext>
  roomLinks: BotGroupRoomLinks
  roomRows: BotGroupTranscriptRows
  sessions: ReadonlyMap<string, BotGroupSession>
  onStop: (botId?: string) => void
  onReply: (botId: string) => void
  scrollMessageToTop: (row: HTMLElement, edge?: 'start' | 'end', inset?: number) => void
}): React.JSX.Element {
  const virtualizerScrollOffset = useRef<(() => number | null | undefined) | null>(null)
  const { scrollMargin, sizerRef } = useNativeChatScrollMargin({
    scrollRef,
    isVisible,
    programmaticScrollMarks,
    scrollOffset: virtualizerScrollOffset
  })
  const getItemKey = useCallback((index: number) => messages[index]?.id ?? index, [messages])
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
  // Unfold all loaded rows only while DOM Find-in-chat has an active query.
  const rangeExtractor = useCallback(
    (range: Range) =>
      findActive
        ? Array.from({ length: range.count }, (_, index) => index)
        : defaultRangeExtractor(range),
    [findActive]
  )
  const { saved, write: saveAnchor } = useNativeChatViewMemory<BotGroupReadingAnchor>(
    'bot-group-reading-anchor'
  )
  const restoredAnchorKeyRef = useRef<string | null>(null)
  const {
    virtualizer,
    virtualItems: candidates,
    totalSize
  } = useWindowedVirtualizer(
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
      // Mount the saved message or the latest replies before the first measured scroll.
      initialOffset: (instance) => {
        if (!isVisible || findActive) {
          return 0
        }
        const end = instance.getTotalSize()
        if (!saved || saved.atEnd) {
          return end
        }
        const index = messages.findIndex((message) => message.id === saved.messageId)
        return index === -1 ? end : (instance.measurementsCache[index]?.start ?? end)
      },
      anchorTo: 'end',
      followOnAppend: false,
      scrollEndThreshold: -1,
      scrollToFn: (offset, options, instance) => {
        const element = instance.scrollElement
        const previous = element?.scrollTop
        // A late size correction based on the old offset can undo the follow hook's scroll.
        if (element && options.adjustments !== undefined && isFollowingEnd()) {
          element.scrollTop = element.scrollHeight
        } else {
          elementScroll(offset, options, instance)
        }
        const landing = element?.scrollTop
        if (element && previous !== undefined && landing !== undefined && landing !== previous) {
          programmaticScrollMarks.mark(landing)
        }
      }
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
      const offset = instance.scrollOffset ?? 0
      const firstMeasure = !instance.itemSizeCache.has(item.key)
      return firstMeasure
        ? item.start < offset
        : item.end <= offset && instance.scrollDirection !== 'backward'
    }
  )
  useLayoutEffect(() => {
    virtualizerScrollOffset.current = () => virtualizer.scrollOffset
  }, [virtualizer])

  const restoreRef = useRef<'waiting' | 'clamped' | 'done'>('waiting')
  const attachedScrollElement = virtualizer.scrollElement
  // Rows above the reader can change height after the last scroll.
  useNativeChatViewDisconnect(() => {
    if (!attachedScrollElement || (saved?.atEnd === false && restoreRef.current !== 'done')) {
      return
    }
    const top = virtualizer.scrollOffset ?? attachedScrollElement.scrollTop
    const row = readerAtEnd() ? undefined : virtualizer.getVirtualItemForOffset(top)
    saveAnchor(
      row && typeof row.key === 'string'
        ? { atEnd: false, messageId: row.key, offsetInRow: top - row.start }
        : { atEnd: true }
    )
  })

  // A room preview may not yet reach the saved line. Finish once the journal fills it in.
  useEffect(() => {
    const element = scrollRef.current
    if (
      restoreRef.current === 'done' ||
      !isVisible ||
      !element ||
      attachedScrollElement !== element ||
      !saved ||
      saved.atEnd
    ) {
      return
    }
    if (restoreRef.current === 'clamped' && (findActive || isFollowingEnd())) {
      restoreRef.current = 'done'
      return
    }
    const index = messages.findIndex((message) => message.id === saved.messageId)
    // getOffsetForIndex clamps the row start to the preview's current scroll range.
    const row = index === -1 ? undefined : virtualizer.measurementsCache[index]
    if (!row) {
      restoreRef.current = 'done'
      return
    }
    if (restoreRef.current === 'waiting') {
      leaveEnd()
      restoredAnchorKeyRef.current = saved.messageId
    }
    const target = Math.max(0, row.start + saved.offsetInRow)
    element.scrollTop = target
    const landing = element.scrollTop
    programmaticScrollMarks.mark(landing)
    if (target - landing <= 1 && row.size > saved.offsetInRow) {
      restoreRef.current = 'done'
      return
    }
    restoreRef.current = 'clamped'
    cancelRestoreRef.current = () => {
      restoreRef.current = 'done'
      restoredAnchorKeyRef.current = null
      cancelRestoreRef.current = null
    }
    return () => {
      cancelRestoreRef.current = null
    }
  }, [
    attachedScrollElement,
    cancelRestoreRef,
    findActive,
    isVisible,
    isFollowingEnd,
    leaveEnd,
    programmaticScrollMarks,
    saved,
    messages,
    virtualizer,
    scrollMargin,
    scrollRef,
    totalSize
  ])

  // A reply can jump to its source only while that turn is mounted.
  const missingTurn = useSyncExternalStore(roomRows.subscribe, () =>
    Boolean(
      quotedMessageId &&
      !ownerRows.has(quotedMessageId) &&
      !roomRows.messageReplyBot(quotedMessageId)
    )
  )
  const virtualItems =
    findActive || missingTurn
      ? candidates
      : botGroupRowsToMount(virtualizer, candidates, messages, quotedMessageId)
  const measureRow = useNativeChatRowMeasure(virtualizer, isVisible)

  return (
    <div ref={sizerRef} data-bot-group-window className="relative w-full">
      {virtualItems.map((item, position) => {
        const message = messages[item.index]
        if (!message) {
          return null
        }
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
                ) : message.fromItems && message.turns.length === 1 ? null : (
                  <BotGroupPeerRequestLine message={message} />
                )}
                {message.turns.map((turn) => (
                  <BotGroupTurn
                    key={turn.operationId}
                    hostId={hostId}
                    groupId={groupId}
                    threadId={threadId}
                    turn={turn}
                    line={message.fromItems && message.turns.length === 1 ? message : undefined}
                    detached={message.detached}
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
                  <BotGroupRemoteAsk key={ask.requestId} ask={ask} />
                ))}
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
