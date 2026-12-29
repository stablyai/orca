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
  isRowAboveReader,
  markLayoutCommitted,
  readerScrollOffset
} from '@/lib/list-interaction/virtualized-scrolling/live-scroll-adjustment'
import type { ProgrammaticScrollMarks } from '@/lib/list-interaction/virtualized-scrolling/programmatic-scroll-marks'
import type { Bot } from '#shared/bot-types'
import type { BotGroup, BotGroupRemoteMember } from '#shared/bots/groups/bot-group'
import { botHostKey } from '#shared/bots/hosts/bot-host-key'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId
} from '#shared/execution-host/execution-host'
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
import { BotGroupRemoteAsk, type RemoteHeaderProfile } from './BotGroupRemoteAsk'
import { BotGroupUnaskedLine } from './BotGroupUnaskedLine'

const BOT_GROUP_WINDOW_OVERSCAN = 6

type TimelineMessage = BotGroupRoomRow
type BotGroupReadingAnchor = { atEnd: true } | { atEnd: false; row: string; offsetInRow: number }
type BotGroupFileContexts = ReturnType<typeof useBotGroupFileContexts>
type BotGroupFileContext = BotGroupFileContexts extends ReadonlyMap<string, infer V> ? V : never

/** A line posted again further down is another row, so the reading position does not follow it. */
const rowKey = ({ id, sequence }: TimelineMessage) => `${id}@${sequence}`

function remoteKey(member: BotGroupRemoteMember): string {
  return botHostKey(toRuntimeExecutionHostId(member.environmentId), member.botId)
}

function remoteHeaderProfiles(
  hostId: BotGroup['hostId'],
  members: BotGroup['remoteMembers'],
  bots: readonly Bot[]
): (ask: BotGroupRemoteMember) => RemoteHeaderProfile {
  // Pairing IDs belong to the computer hosting the room.
  if (hostId !== LOCAL_EXECUTION_HOST_ID || !members?.length) {
    return (ask) => ask
  }
  const saved = new Map<string, RemoteHeaderProfile | null>()
  for (const member of members) {
    const key = remoteKey(member)
    saved.set(key, saved.has(key) ? null : member)
  }
  const listed = new Map<string, RemoteHeaderProfile | null>()
  for (const bot of bots) {
    const key = botHostKey(bot.hostId, bot.id)
    if (saved.get(key)) {
      listed.set(key, listed.has(key) ? null : bot)
    }
  }
  return (ask) => {
    const key = remoteKey(ask)
    return listed.get(key) ?? saved.get(key) ?? ask
  }
}

export function BotGroupMessageList({
  messages,
  bots,
  remoteMembers,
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
  bots: readonly Bot[]
  remoteMembers: BotGroup['remoteMembers']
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
  const profileFor = useMemo(
    () => remoteHeaderProfiles(hostId, remoteMembers, bots),
    [hostId, remoteMembers, bots]
  )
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
                  <BotGroupRemoteAsk key={ask.requestId} ask={ask} profile={profileFor(ask)}>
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
