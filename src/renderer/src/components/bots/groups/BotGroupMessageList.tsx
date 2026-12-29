import {
  Fragment,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef
} from 'react'
import { cn } from '@/lib/class-names'
import { useWindowedVirtualizer } from '@/lib/list-interaction/use-windowed-command-virtualizer'
import {
  createLiveScrollToFn,
  isRowAboveReader,
  markLayoutCommitted,
  readerScrollOffset
} from '@/lib/list-interaction/virtualized-scrolling/live-scroll-adjustment'
import type { ProgrammaticScrollMarks } from '@/lib/list-interaction/virtualized-scrolling/programmatic-scroll-marks'
import type { BotGroup } from '../../../../../shared/bots/groups/bot-group'
import type { NativeChatMessage } from '../../../../../shared/native-chat/native-chat-types'
import { MessageRow } from '../../native-chat/messages/rows/NativeChatMessageRow'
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
import { BotGroupPostActions, BotGroupPostMarks } from './BotGroupPostTools'
import { BotGroupPostedRow } from './BotGroupPostedRow'
import { botGroupPostLandedProps, useBotGroupPostLanding } from './use-bot-group-post-landing'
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
  roomId,
  hasEarlier,
  onLoadEarlier,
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
  ownerRows,
  roomContext,
  fileContexts,
  roomLinks,
  roomRows,
  sessions,
  onStop,
  onReply,
  revealRef,
  scrollMessageToTop,
  unaskedOwnerIds
}: {
  messages: readonly TimelineMessage[]
  roomId: string
  hasEarlier: boolean
  onLoadEarlier: () => void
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
    () => createLiveScrollToFn(programmaticScrollMarks),
    [programmaticScrollMarks]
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

  // Restore only once the virtualizer itself has attached its scrollElement (after commit 2's
  // layout effect); before attachment getOffsetForIndex returns [0, 'start'].
  const attachedScrollElement = virtualizer.scrollElement
  useEffect(() => {
    if (showLatest && isVisible && attachedScrollElement && messages.length > 0) {
      restoredAnchorRef.current = true
      showLatest()
    }
  }, [attachedScrollElement, isVisible, messages.length, showLatest])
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
    const index = messages.findIndex((message) => rowKey(message) === saved.row)
    if (index === -1) {
      return
    }
    const offset = virtualizer.getOffsetForIndex(index, 'start')
    if (!offset) {
      return
    }
    leaveEnd()
    restoredAnchorKeyRef.current = saved.row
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
  const landedId = useBotGroupPostLanding({
    roomId,
    messages,
    ready: isVisible && attachedScrollElement !== null,
    hasEarlier,
    onLoadEarlier,
    leaveEnd,
    scrollRef,
    scrollTo: (index) => virtualizer.scrollToIndex(index, { align: 'start' })
  })
  useImperativeHandle(
    revealRef,
    () => (messageId: string) => {
      const index = messages.findIndex((message) => botGroupRowHolds(message, messageId))
      if (index === -1) {
        return false
      }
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
    [leaveEnd, messages, scrollMessageToTop, scrollRef, virtualizer]
  )

  return (
    <div ref={sizerRef} data-bot-group-window className="relative w-full">
      {virtualItems.map((item, position) => {
        const message = messages[item.index]
        if (!message) {
          return null
        }
        const line =
          message.author.kind === 'bot' && !message.posted && message.turns.length === 1
            ? message
            : undefined
        const previousEnd = virtualItems[position - 1]?.end ?? scrollMargin
        return (
          <Fragment key={item.key}>
            <div aria-hidden style={{ height: Math.max(0, item.start - previousEnd) }} />
            <div data-index={item.index} ref={measureRow} className="w-full">
              <div
                className={cn(
                  'relative space-y-5 empty:hidden',
                  item.index < messages.length - 1 && 'pb-6'
                )}
              >
                {message.detached ? null : ownerRows.has(message.id) ? (
                  <div {...botGroupPostLandedProps(landedId === message.id, 'group/post')}>
                    <MessageRow
                      message={ownerRows.get(message.id)!}
                      expandSignal={false}
                      structuredAttachments
                      runtimeContext={roomContext?.runtimeContext ?? null}
                      onScrollMessageToTop={scrollMessageToTop}
                    />
                    <BotGroupPostMarks postId={message.id} className="justify-end" />
                    <BotGroupPostActions
                      postId={message.id}
                      editText={message.automationRun || message.command ? undefined : message.text}
                      className="absolute bottom-0 left-0 can-hover:opacity-0 group-focus-within/post:opacity-100 group-hover/post:opacity-100"
                    />
                  </div>
                ) : message.posted ? (
                  <BotGroupPostedRow
                    message={message}
                    landed={landedId === message.id}
                    hostId={hostId}
                    files={
                      (message.author.kind === 'bot' && fileContexts.get(message.author.id)) || null
                    }
                    {...{ roomLinks, tabId, isVisible }}
                    scrollMessageToTop={scrollMessageToTop}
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
                    landed={landedId === turn.operationId}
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
                    landed={landedId === ask.requestId}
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
