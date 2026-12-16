import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef } from 'react'
import { defaultRangeExtractor, elementScroll, type Range } from '@tanstack/react-virtual'
import { useWindowedVirtualizer } from '@/lib/list-interaction/use-windowed-command-virtualizer'
import type { ProgrammaticScrollMarks } from '@/lib/list-interaction/virtualized-scrolling/programmatic-scroll-marks'
import type { Bot } from '../../../../shared/bot-types'
import type { BotGroup, BotGroupMessage } from '../../../../shared/bots/bot-group'
import type { NativeChatMessage } from '../../../../shared/native-chat/native-chat-types'
import { MessageRow } from '../native-chat/messages/rows/NativeChatMessageRow'
import { measureNativeChatRowElement } from '../native-chat/viewport/virtualization/use-native-chat-kept-row-sizes'
import { useNativeChatRowMeasure } from '../native-chat/viewport/virtualization/use-native-chat-row-measure'
import { useNativeChatScrollMargin } from '../native-chat/viewport/virtualization/use-native-chat-scroll-margin'
import {
  KEPT_TRANSCRIPTS_PER_TAB,
  useNativeChatViewMemory,
  useNativeChatViewState
} from '../native-chat/pane/ownership/native-chat-view-memory'
import { useNativeChatReplyTarget } from '../native-chat/composer/reply/native-chat-reply-target'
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

export function BotGroupMessageList({
  messages,
  hasEarlier,
  hostId,
  groupId,
  threadId,
  tabId,
  isVisible,
  findActive,
  draftScope,
  scrollRef,
  programmaticScrollMarks,
  isFollowingEnd,
  leaveEnd,
  ownerRows,
  roomContext,
  fileContexts,
  roomLinks,
  roomRows,
  sessions,
  onStop,
  replyBots,
  onReply,
  scrollMessageToTop
}: {
  messages: readonly TimelineMessage[]
  hasEarlier: boolean
  hostId: BotGroup['hostId']
  groupId: string
  threadId: string | undefined
  tabId: string
  isVisible: boolean
  findActive: boolean
  draftScope: string
  scrollRef: React.RefObject<HTMLDivElement | null>
  programmaticScrollMarks: ProgrammaticScrollMarks
  isFollowingEnd: () => boolean
  leaveEnd: () => void
  ownerRows: ReadonlyMap<string, NativeChatMessage>
  roomContext: BotGroupFileContext | null
  fileContexts: ReadonlyMap<string, BotGroupFileContext>
  roomLinks: BotGroupRoomLinks
  roomRows: BotGroupTranscriptRows
  sessions: ReadonlyMap<string, BotGroupSession>
  onStop: (botId?: string) => void
  replyBots: readonly Bot[]
  onReply: (botId: string) => void
  scrollMessageToTop: (row: HTMLElement, edge?: 'start' | 'end', inset?: number) => void
}): React.JSX.Element {
  // A member can rejoin with a new session while their historical turns stay revoked.
  const replyIds = useMemo(() => new Set(replyBots.map((bot) => bot.id)), [replyBots])
  const virtualizerScrollOffset = useRef<(() => number | null | undefined) | null>(null)
  const { scrollMargin, sizerRef, syncHistoryInset } = useNativeChatScrollMargin({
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
  // The reply strip jumps to a DOM row. Keep just its containing post mounted beyond overscan.
  const target = useNativeChatReplyTarget(draftScope)
  const [pinned, setPinned] = useNativeChatViewState<{ targetId: string; postId: string } | null>(
    `bot-group-quoted-post:${draftScope}`,
    null,
    KEPT_TRANSCRIPTS_PER_TAB
  )
  useLayoutEffect(() => {
    if (!target?.messageId) {
      setPinned(null)
      return
    }
    if (pinned?.targetId === target.id) {
      return
    }
    const postId = scrollRef.current
      ?.querySelector(`[data-native-chat-message-id="${CSS.escape(target.messageId)}"]`)
      ?.closest<HTMLElement>('[data-group-post]')?.dataset.groupPost
    if (postId) {
      setPinned({ targetId: target.id, postId })
    }
  }, [pinned, scrollRef, setPinned, target])
  const pinnedIndex =
    pinned && pinned.targetId === target?.id
      ? messages.findIndex((message) => message.id === pinned.postId)
      : -1
  const rangeExtractor = useCallback(
    (range: Range) => {
      if (findActive) {
        return Array.from({ length: range.count }, (_, index) => index)
      }
      const indices = defaultRangeExtractor(range)
      if (pinnedIndex >= 0 && !indices.includes(pinnedIndex)) {
        return pinnedIndex < indices[0] ? [pinnedIndex, ...indices] : [...indices, pinnedIndex]
      }
      return indices
    },
    [findActive, pinnedIndex]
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
      // The transcript pins the tail itself. Virtualizer corrections would pull it back up.
      if (isFollowingEnd()) {
        return false
      }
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
    syncHistoryInset(hasEarlier)
  }, [virtualizer, syncHistoryInset, hasEarlier])

  // Anchor reading position by message id + row offset so remounting with estimated row heights lands on the exact row.
  const { saved, write } = useNativeChatViewMemory<BotGroupReadingAnchor>(
    `bot-group-reading-anchor:${draftScope}`,
    KEPT_TRANSCRIPTS_PER_TAB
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
      if (isFollowingEnd()) {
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
              offsetInRow: scrollTop - anchor.start
            }
          : { atEnd: true }
    }
    element.addEventListener('scroll', capture, { passive: true })
    return () => {
      element.removeEventListener('scroll', capture)
    }
  }, [isVisible, isFollowingEnd, scrollRef])

  // Estimated starts are short by the column inset until the scroll margin has been measured.
  const attachedScrollElement = virtualizer.scrollElement
  useEffect(() => {
    if (restoredAnchorRef.current || !isVisible || messages.length === 0) {
      return
    }
    const element = scrollRef.current
    if (!attachedScrollElement || !element || scrollMargin === 0) {
      return
    }
    restoredAnchorRef.current = true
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
    saved,
    scrollMargin,
    scrollRef,
    virtualizer
  ])

  useEffect(
    () => () => {
      write(latestAnchorRef.current)
    },
    [write]
  )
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
            <div
              data-index={item.index}
              data-group-post={message.id}
              ref={measureRow}
              className="w-full"
            >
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
                    onReply={replyIds.has(turn.botId) ? onReply : undefined}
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
