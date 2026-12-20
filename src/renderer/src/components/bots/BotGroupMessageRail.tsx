import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { BotGroup, BotGroupMessage } from '../../../../shared/bots/bot-group'
import type { NativeChatMessage } from '../../../../shared/native-chat/native-chat-types'
import { NativeChatMessageRail } from '../native-chat/viewport/rail/NativeChatMessageRail'
import {
  mergeNativeChatRailOutline,
  type NativeChatRailItem
} from '../native-chat/viewport/rail/native-chat-message-rail-items'
import { NATIVE_CHAT_RAIL_MIN_WIDTH_PX } from '../native-chat/viewport/rail/use-native-chat-message-rail'
import type { BotGroupMessageListHandle } from './BotGroupMessageList'
import { useBotGroupMessageRail } from './use-bot-group-message-rail'
import { useBotGroupRailOutline } from './use-bot-group-rail-outline'

type TimelineMessage = BotGroupMessage & { detached?: true }

/** Bound older-history paging for one rail pick, as the native chat history jump does. */
const BOT_GROUP_RAIL_MAX_EARLIER_PAGES = 200

/** The earliest sequence among loaded rows, which the timeline may not list first. */
function oldestLoadedSequence(messages: readonly TimelineMessage[]): number | undefined {
  return messages.length === 0
    ? undefined
    : messages.reduce((oldest, message) => Math.min(oldest, message.sequence), Infinity)
}

/** The rail hides in narrow panes; mirror that check for an outline-only rail. */
function widePane(scrollRef: React.RefObject<HTMLDivElement | null>): boolean {
  return (scrollRef.current?.clientWidth ?? 0) >= NATIVE_CHAT_RAIL_MIN_WIDTH_PX
}

type CommittedRoom = {
  messages: readonly TimelineMessage[]
  hasEarlier: boolean
  loadEarlier: () => Promise<unknown> | undefined
}

/** Resolves after the next commit, so the rows a settled page added can be read. */
function nextCommit(waiters: Set<() => void>): Promise<void> {
  return new Promise((resolve) => waiters.add(resolve))
}

/** The native chat message rail over a desktop group room: one tick per message the owner sent,
 *  jumping to it in the shared transcript and paging older history in when it is not loaded. */
export function BotGroupMessageRail({
  roomId,
  group,
  threadId,
  messages,
  ownerRows,
  hasEarlier,
  loadEarlier,
  isVisible,
  scrollRef,
  listRef,
  leaveEnd
}: {
  roomId: string
  group: Pick<BotGroup, 'id' | 'hostId'> | undefined
  threadId: string | undefined
  messages: readonly TimelineMessage[]
  ownerRows: ReadonlyMap<string, NativeChatMessage>
  hasEarlier: boolean
  loadEarlier: () => Promise<unknown> | undefined
  isVisible: boolean
  scrollRef: React.RefObject<HTMLDivElement | null>
  listRef: React.RefObject<BotGroupMessageListHandle | null>
  leaveEnd: () => void
}): React.JSX.Element {
  const loadedRail = useBotGroupMessageRail({ scrollRef, listRef, messages, ownerRows, hasEarlier })
  const outline = useBotGroupRailOutline({
    group,
    threadId,
    oldestSequence: oldestLoadedSequence(messages),
    hasEarlier,
    isVisible
  })
  const items = mergeNativeChatRailOutline(outline, loadedRail.items)
  const rail =
    items === loadedRail.items
      ? loadedRail
      : {
          ...loadedRail,
          items,
          listMode: true,
          // Older owner posts can sit above a loaded window that holds none.
          visible:
            loadedRail.visible ||
            (items.length > 0 && loadedRail.items.length === 0 && widePane(scrollRef))
        }
  const railRef = useRef<HTMLDivElement | null>(null)
  // A pick whose post sits in older history pulses while older pages load.
  const [pendingId, setPendingId] = useState<string | null>(null)
  const activateRef = useRef(loadedRail.onActivate)
  const committedRef = useRef<CommittedRoom>({ messages, hasEarlier, loadEarlier })
  const waitersRef = useRef(new Set<() => void>())
  const jumpRef = useRef<AbortController | null>(null)

  useLayoutEffect(() => {
    activateRef.current = loadedRail.onActivate
    committedRef.current = { messages, hasEarlier, loadEarlier }
    const waiters = [...waitersRef.current]
    waitersRef.current.clear()
    for (const resolve of waiters) {
      resolve()
    }
  })

  // A newer pick, another room, hiding the room, or unmounting abandons an older-history jump.
  useEffect(() => {
    const waiters = waitersRef.current
    return () => {
      jumpRef.current?.abort()
      jumpRef.current = null
      for (const resolve of waiters) {
        resolve()
      }
      waiters.clear()
    }
  }, [roomId, isVisible])

  const land = useCallback(
    (id: string): void => {
      if (listRef.current?.scrollToMessage(id)) {
        activateRef.current(id)
      }
    },
    [listRef]
  )

  const loadUntilLoaded = useCallback(async (id: string, signal: AbortSignal): Promise<boolean> => {
    for (let pages = 0; pages <= BOT_GROUP_RAIL_MAX_EARLIER_PAGES; pages += 1) {
      if (signal.aborted) {
        return false
      }
      const room = committedRef.current
      if (room.messages.some((message) => message.id === id)) {
        return true
      }
      if (!room.hasEarlier || pages === BOT_GROUP_RAIL_MAX_EARLIER_PAGES) {
        return false
      }
      const page = room.loadEarlier()
      if (page) {
        await page
      }
      if (signal.aborted) {
        return false
      }
      await nextCommit(waitersRef.current)
    }
    return false
  }, [])

  const onSelect = useCallback(
    (item: NativeChatRailItem) => {
      jumpRef.current?.abort()
      jumpRef.current = null
      if (item.slotIndex !== null) {
        setPendingId(null)
        land(item.id)
        return
      }
      const controller = new AbortController()
      jumpRef.current = controller
      setPendingId(item.id)
      void loadUntilLoaded(item.id, controller.signal).then((found) => {
        if (controller.signal.aborted) {
          return
        }
        jumpRef.current = null
        setPendingId(null)
        if (found) {
          land(item.id)
        }
      })
    },
    [land, loadUntilLoaded]
  )

  return (
    <NativeChatMessageRail
      rail={rail}
      railRef={railRef}
      scrollRef={scrollRef}
      onSelect={onSelect}
      onReaderScroll={(deltaY) => {
        if (deltaY < 0) {
          leaveEnd()
        }
      }}
      pendingId={pendingId}
      listEnabled={isVisible}
    />
  )
}
