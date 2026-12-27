import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type Ref
} from 'react'
import type { BotGroup, BotGroupMessage } from '../../../../../shared/bots/groups/bot-group'
import type { BotGroupPostedReply } from '../../../../../shared/bots/groups/bot-group-schema'
import type { NativeChatMessage } from '../../../../../shared/native-chat/native-chat-types'
import { NativeChatMessageRail } from '../../native-chat/viewport/rail/NativeChatMessageRail'
import {
  mergeNativeChatRailOutline,
  type NativeChatRailItem
} from '../../native-chat/viewport/rail/native-chat-message-rail-items'
import { NATIVE_CHAT_RAIL_MIN_WIDTH_PX } from '../../native-chat/viewport/rail/use-native-chat-message-rail'
import type { BotGroupMessageListHandle } from './BotGroupMessageList'
import { useBotGroupMessageRail } from './use-bot-group-message-rail'
import { useBotGroupRailOutline } from './use-bot-group-rail-outline'

type TimelineMessage = BotGroupMessage & { detached?: true }

/** Bound older-history paging for one rail pick, as the native chat history jump does. */
const BOT_GROUP_RAIL_MAX_EARLIER_PAGES = 500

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

/** Lets the room cancel an older-history jump, e.g. when the reader jumps to latest. */
export type BotGroupMessageRailHandle = {
  cancelJump: () => void
  /** Counts rail picks and cancellations, so a send can tell a pick made after it was submitted. */
  jumpSerial: () => number
}

const BOT_GROUP_RAIL_COMMIT_WAIT_MS = 1000

type CommittedRoom = {
  messages: readonly TimelineMessage[]
  hasEarlier: boolean
  loadEarlier: () => Promise<unknown> | undefined
}

/** Resolves after the next commit or after `timeoutMs`, so the rows a settled page added can be read. */
function commitOrTimeout(waiters: Set<() => void>, timeoutMs: number): Promise<void> {
  return new Promise((resolve) => {
    const done = (): void => {
      waiters.delete(done)
      clearTimeout(timer)
      resolve()
    }
    const timer = setTimeout(done, timeoutMs)
    waiters.add(done)
  })
}

/** The native chat message rail over a desktop group room: one tick per message the owner sent,
 *  jumping to it in the shared transcript and paging older history in when it is not loaded. */
export function BotGroupMessageRail({
  ref,
  roomId,
  group,
  threadId,
  messages,
  ownerRows,
  loaded,
  replies,
  hasEarlier,
  loadEarlier,
  isVisible,
  scrollRef,
  listRef,
  onPendingChange
}: {
  ref?: Ref<BotGroupMessageRailHandle>
  roomId: string
  group: Pick<BotGroup, 'id' | 'hostId' | 'members' | 'remoteMembers'> | undefined
  threadId: string | undefined
  messages: readonly TimelineMessage[]
  ownerRows: ReadonlyMap<string, NativeChatMessage>
  /** The loaded posts as read, before placed replies moved into detached rows. */
  loaded: readonly BotGroupMessage[]
  replies: readonly BotGroupPostedReply[]
  hasEarlier: boolean
  loadEarlier: () => Promise<unknown> | undefined
  isVisible: boolean
  scrollRef: React.RefObject<HTMLDivElement | null>
  listRef: React.RefObject<BotGroupMessageListHandle | null>
  /** An older-history jump is paging in, so the room can offer to cancel it. */
  onPendingChange?: (pending: boolean) => void
}): React.JSX.Element {
  const loadedRail = useBotGroupMessageRail({
    scrollRef,
    listRef,
    messages,
    ownerRows,
    loaded,
    replies
  })
  const outline = useBotGroupRailOutline({
    group,
    threadId,
    oldestSequence: oldestLoadedSequence(messages),
    hasEarlier,
    isVisible
  })
  const items = mergeNativeChatRailOutline(outline, loadedRail.items)
  const previewed = loadedRail.previewId
    ? items.find((item) => item.id === loadedRail.previewId)
    : undefined
  const rail =
    items === loadedRail.items
      ? loadedRail
      : {
          ...loadedRail,
          items,
          // Loaded posts supply replies from the room; older outline posts carry theirs on the item.
          previewReply: loadedRail.previewReply || previewed?.reply || '',
          // Older owner posts can sit above a loaded window that holds none.
          visible:
            loadedRail.visible ||
            (items.length > 0 && loadedRail.items.length === 0 && widePane(scrollRef))
        }
  // A pick whose post sits in older history pulses while older pages load.
  const [pendingId, setPendingId] = useState<string | null>(null)
  useEffect(() => {
    onPendingChange?.(pendingId !== null)
  }, [pendingId, onPendingChange])
  const activateRef = useRef(loadedRail.onActivate)
  const committedRef = useRef<CommittedRoom>({ messages, hasEarlier, loadEarlier })
  const waitersRef = useRef(new Set<() => void>())
  const jumpRef = useRef<AbortController | null>(null)
  const jumpSerialRef = useRef(0)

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
      setPendingId(null)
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

  const cancelJump = useCallback(() => {
    jumpSerialRef.current += 1
    jumpRef.current?.abort()
    jumpRef.current = null
    setPendingId(null)
  }, [])
  useImperativeHandle(ref, () => ({ cancelJump, jumpSerial: () => jumpSerialRef.current }), [
    cancelJump
  ])

  const loadUntilLoaded = useCallback(async (id: string, signal: AbortSignal): Promise<boolean> => {
    let stalls = 0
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
      const oldestBefore = oldestLoadedSequence(room.messages)
      const page = room.loadEarlier()
      if (page) {
        await page.catch(() => undefined)
      }
      if (signal.aborted) {
        return false
      }
      // The page may already have committed, or added nothing; never wait on a commit forever.
      await commitOrTimeout(waitersRef.current, BOT_GROUP_RAIL_COMMIT_WAIT_MS)
      const oldestAfter = oldestLoadedSequence(committedRef.current.messages)
      stalls = oldestAfter === oldestBefore ? stalls + 1 : 0
      // Two older pages in a row that loaded nothing: the read failed or history stalled.
      if (stalls >= 2) {
        return committedRef.current.messages.some((message) => message.id === id)
      }
    }
    return false
  }, [])

  const onSelect = useCallback(
    (item: NativeChatRailItem) => {
      jumpSerialRef.current += 1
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
      onSelect={onSelect}
      pendingId={pendingId}
      listEnabled={isVisible}
    />
  )
}

/** Submitting a send returns the room to the latest message and cancels the older-history jump
 *  active then. A rail pick the reader makes after submitting is newer navigation, so the send
 *  finishing leaves it alone instead of cancelling it and jumping back to latest. */
export function useBotGroupSendJumpGuard(
  railRef: React.RefObject<BotGroupMessageRailHandle | null>,
  jumpToLatest: () => void
): { onSubmitted: () => void; onSent: () => void } {
  // The rail's serial right after the send in flight was submitted.
  const submittedSerialRef = useRef<number | null>(null)
  const onSubmitted = useCallback(() => {
    railRef.current?.cancelJump()
    submittedSerialRef.current = railRef.current?.jumpSerial() ?? null
    jumpToLatest()
  }, [jumpToLatest, railRef])
  const onSent = useCallback(() => {
    const rail = railRef.current
    const submitted = submittedSerialRef.current
    submittedSerialRef.current = null
    if (rail && submitted !== null && rail.jumpSerial() !== submitted) {
      return
    }
    rail?.cancelJump()
    jumpToLatest()
  }, [jumpToLatest, railRef])
  return useMemo(() => ({ onSubmitted, onSent }), [onSubmitted, onSent])
}
