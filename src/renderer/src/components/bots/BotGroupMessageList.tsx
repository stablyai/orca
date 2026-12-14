import { cn } from '@/lib/class-names'
import { Fragment, useCallback, useEffect, useLayoutEffect, useRef } from 'react'
import { defaultRangeExtractor, elementScroll, type Range } from '@tanstack/react-virtual'
import { useWindowedVirtualizer } from '@/lib/list-interaction/use-windowed-command-virtualizer'
import type { ProgrammaticScrollMarks } from '@/lib/list-interaction/virtualized-scrolling/programmatic-scroll-marks'
import type { BotGroup, BotGroupMessage } from '../../../../shared/bots/bot-group'
import type { NativeChatMessage } from '../../../../shared/native-chat/native-chat-types'
import { MessageRow } from '../native-chat/messages/rows/NativeChatMessageRow'
import { measureNativeChatRowElement } from '../native-chat/viewport/virtualization/use-native-chat-kept-row-sizes'
import { useNativeChatRowMeasure } from '../native-chat/viewport/virtualization/use-native-chat-row-measure'
import { useNativeChatScrollMargin } from '../native-chat/viewport/virtualization/use-native-chat-scroll-margin'
import { useNativeChatViewMemory } from '../native-chat/pane/ownership/native-chat-view-memory'
import type { BotGroupRoomLinks } from './use-bot-group-room-links'
import type { useBotGroupFileContexts } from './BotGroupTranscriptOwner'
import type { BotGroupSession } from './BotGroupSessionReader'
import type { BotGroupTranscriptRows } from './bot-group-transcript-rows'
import { BotGroupPeerRequestLine } from './BotGroupPeerRequestLine'
import { BotGroupTurn } from './BotGroupTurn'
import { BotGroupRemoteAsk } from './BotGroupRemoteAsk'

const BOT_GROUP_WINDOW_OVERSCAN = 6

type TimelineMessage = BotGroupMessage & { detached?: true }
type BotGroupReadingAnchor =
  | { atEnd: true }
  | { atEnd: false; messageId: string; offsetInRow: number }
type BotGroupFileContexts = ReturnType<typeof useBotGroupFileContexts>
type BotGroupFileContext = BotGroupFileContexts extends ReadonlyMap<string, infer V> ? V : never

// A steer shares the opening turn's clock. Only compact it when both the room
// record and the indexed journal agree it ended successfully with no reply.
function isJoinedStatusPost(
  message: TimelineMessage,
  sessions: ReadonlyMap<string, BotGroupSession>
): boolean {
  const [turn] = message.turns
  if (
    message.author.kind !== 'bot' ||
    message.detached ||
    message.pausedAfter ||
    message.remoteAsks?.length ||
    message.turns.length !== 1 ||
    !turn ||
    turn.outcome !== 'success' ||
    turn.reply !== null ||
    turn.answer !== undefined ||
    turn.error !== undefined ||
    turn.failure ||
    turn.revoked ||
    turn.workerDispatchIds?.length
  ) {
    return false
  }
  const session = sessions.get(turn.sessionId)
  if (!session || session.queuedMessages.holds(turn.operationId)) {
    return false
  }
  // The journal resolves the latest attempt, including resubmitted queue cards.
  const { submission } = session.groupTurnItems.readOperation(turn.operationId)
  if (
    submission?.dispatchState !== 'accepted' ||
    submission.notAnswered !== undefined ||
    submission.answeredInTurn?.via !== 'steer'
  ) {
    return false
  }
  const items = turn.frozenItems ?? session.groupTurnItems(turn.operationId)
  const [item] = items
  return (
    items.length === 1 &&
    item?.itemId === submission.answeredInTurn.turnItemId &&
    item.body.kind === 'turn' &&
    item.body.state === 'completed' &&
    item.body.outcome === 'success'
  )
}

export function BotGroupMessageList({
  messages,
  hostId,
  groupId,
  threadId,
  tabId,
  isVisible,
  findActive,
  scrollRef,
  programmaticScrollMarks,
  readerAtEnd,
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
  scrollRef: React.RefObject<HTMLDivElement | null>
  programmaticScrollMarks: ProgrammaticScrollMarks
  readerAtEnd: () => boolean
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
      // A one-line update is 16 + 4 + 24 px, plus 12 px between posts. Starting
      // at a full turn's estimate can shift the restored anchor by several rows.
      if (isJoinedStatusPost(message, sessions)) {
        return index < messages.length - 1 ? 56 : 44
      }
      return 120 + message.turns.length * 180 + (message.remoteAsks?.length ?? 0) * 80
    },
    [messages, sessions]
  )
  // Unfold all loaded rows only while DOM Find-in-chat has an active query.
  const rangeExtractor = useCallback(
    (range: Range) =>
      findActive
        ? Array.from({ length: range.count }, (_, index) => index)
        : defaultRangeExtractor(range),
    [findActive]
  )
  const restoredAnchorKeyRef = useRef<string | null>(null)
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
      scrollToFn: (offset, options, instance) => {
        const element = instance.scrollElement
        const previous = element?.scrollTop
        elementScroll(offset, options, instance)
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

  // Anchor reading position by message id + row offset so remounting with estimated row heights lands on the exact row.
  const readingAnchorMemory = useNativeChatViewMemory<BotGroupReadingAnchor>(
    'bot-group-reading-anchor'
  )
  const restoredAnchorRef = useRef(false)
  const latestAnchorRef = useRef<BotGroupReadingAnchor>({ atEnd: true })
  const latestMessagesRef = useRef(messages)
  const latestVirtualizerRef = useRef(virtualizer)
  useLayoutEffect(() => {
    latestMessagesRef.current = messages
    latestVirtualizerRef.current = virtualizer
  }, [messages, virtualizer])

  // Track the current row anchor on scroll in a ref (zero view-memory writes during scroll) so
  // unmount cleanup never depends on ancestor scrollRef.current still being attached in React 19.
  useEffect(() => {
    const element = scrollRef.current
    if (!element || !isVisible) {
      return
    }
    const capture = (): void => {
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
              messageId: message.id,
              offsetInRow: Math.max(0, scrollTop - anchor.start)
            }
          : { atEnd: true }
    }
    element.addEventListener('scroll', capture, { passive: true })
    return () => {
      element.removeEventListener('scroll', capture)
    }
  }, [isVisible, readerAtEnd, scrollRef])

  // Restore only once the virtualizer itself has attached its scrollElement (after commit 2's
  // layout effect); before attachment getOffsetForIndex returns [0, 'start'].
  const attachedScrollElement = virtualizer.scrollElement
  useEffect(() => {
    if (restoredAnchorRef.current || !isVisible || messages.length === 0) {
      return
    }
    const element = scrollRef.current
    if (!attachedScrollElement || !element) {
      return
    }
    restoredAnchorRef.current = true
    const saved = readingAnchorMemory.saved
    if (!saved || saved.atEnd) {
      return
    }
    const index = messages.findIndex((message) => message.id === saved.messageId)
    if (index === -1) {
      return
    }
    const offset = virtualizer.getOffsetForIndex(index, 'start')
    if (!offset) {
      return
    }
    leaveEnd()
    restoredAnchorKeyRef.current = saved.messageId
    const target = Math.max(0, offset[0] + saved.offsetInRow)
    element.scrollTop = target
    programmaticScrollMarks.mark(element.scrollTop)
    latestAnchorRef.current = saved
  }, [
    attachedScrollElement,
    isVisible,
    leaveEnd,
    messages,
    programmaticScrollMarks,
    readingAnchorMemory.saved,
    scrollMargin,
    scrollRef,
    virtualizer
  ])

  useEffect(
    () => () => {
      readingAnchorMemory.write(latestAnchorRef.current)
    },
    [readingAnchorMemory]
  )
  const measureRow = useNativeChatRowMeasure(virtualizer, isVisible)

  return (
    <div ref={sizerRef} data-bot-group-window className="relative w-full">
      {virtualItems.map((item, position) => {
        const message = messages[item.index]
        if (!message) {
          return null
        }
        const joinedUpdate = isJoinedStatusPost(message, sessions)
        const previousEnd = virtualItems[position - 1]?.end ?? scrollMargin
        return (
          <Fragment key={item.key}>
            <div aria-hidden style={{ height: Math.max(0, item.start - previousEnd) }} />
            <div data-index={item.index} ref={measureRow} className="w-full">
              <div
                className={cn(
                  'empty:hidden',
                  joinedUpdate
                    ? 'flex flex-col gap-5 has-[>[data-group-joined-status]]:gap-1'
                    : 'space-y-5',
                  item.index < messages.length - 1 &&
                    (joinedUpdate ? 'pb-6 has-[>[data-group-joined-status]]:pb-3' : 'pb-6')
                )}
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
                    joinedUpdate={joinedUpdate}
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
