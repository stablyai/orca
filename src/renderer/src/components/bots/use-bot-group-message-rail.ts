// The native chat rail's state for a group room, read from the room's own virtualized rows.

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import type { BotGroupMessage, BotGroupPostedReply } from '../../../../shared/bots/bot-group-schema'
import type { NativeChatMessage } from '../../../../shared/native-chat/native-chat-types'
import {
  NATIVE_CHAT_RAIL_MAX_TICKS,
  nativeChatRailTickCapacity
} from '../native-chat/viewport/rail/native-chat-message-rail-items'
import {
  NATIVE_CHAT_RAIL_MIN_WIDTH_PX,
  type NativeChatMessageRailState
} from '../native-chat/viewport/rail/use-native-chat-message-rail'
import { botGroupRailReplyPreview, buildBotGroupRailItems } from './bot-group-message-rail-items'
import type { BotGroupMessageListHandle } from './BotGroupMessageList'

type TimelineMessage = BotGroupMessage & { detached?: true }

/** A row whose top is within this many pixels under the fold still counts as the one being read. */
const ACTIVE_FOLD_SLACK_PX = 8

const ignorePreview = (): void => undefined

export function useBotGroupMessageRail({
  scrollRef,
  listRef,
  messages,
  ownerRows,
  loaded,
  replies
}: {
  scrollRef: React.RefObject<HTMLDivElement | null>
  listRef: React.RefObject<BotGroupMessageListHandle | null>
  messages: readonly TimelineMessage[]
  ownerRows: ReadonlyMap<string, NativeChatMessage>
  /** The loaded posts as read, before the timeline moved placed replies into detached rows. */
  loaded: readonly BotGroupMessage[]
  replies: readonly BotGroupPostedReply[]
}): NativeChatMessageRailState {
  const [activeId, setActiveId] = useState<string | null>(null)
  const [wideEnough, setWideEnough] = useState(true)
  const [maxTicks, setMaxTicks] = useState(NATIVE_CHAT_RAIL_MAX_TICKS)

  const items = useMemo(() => buildBotGroupRailItems(messages, ownerRows), [messages, ownerRows])

  const clickedRef = useRef<string | null>(null)
  const readActiveId = useCallback(() => {
    const element = scrollRef.current
    const list = listRef.current
    if (!element || !list) {
      return
    }
    const clicked = clickedRef.current
    if (clicked !== null) {
      // Keep a clicked tick lit until the reader scrolls away from where the jump landed.
      const index = items.find((item) => item.id === clicked)?.slotIndex
      const top = index == null ? null : list.rowTop(index)
      if (top !== null && Math.abs(top - element.scrollTop) <= ACTIVE_FOLD_SLACK_PX + 1) {
        return
      }
      clickedRef.current = null
    }
    const current = items
    if (current.length === 0) {
      return
    }
    const atEnd = element.scrollTop + element.clientHeight >= element.scrollHeight - 2
    if (atEnd) {
      setActiveId(current.at(-1)?.id ?? null)
      return
    }
    // Binary search the last owner post whose row starts at or above the fold.
    const fold = element.scrollTop + ACTIVE_FOLD_SLACK_PX
    let low = 0
    let high = current.length - 1
    let active = current[0]!.id
    while (low <= high) {
      const middle = (low + high) >> 1
      const item = current[middle]!
      const top = item.slotIndex === null ? null : list.rowTop(item.slotIndex)
      if (top !== null && top <= fold) {
        active = item.id
        low = middle + 1
      } else {
        high = middle - 1
      }
    }
    setActiveId(active)
  }, [items, listRef, scrollRef])

  // Group rows are few compared with a streaming native chat, so read the active tick directly.
  useEffect(() => {
    const element = scrollRef.current
    if (!element) {
      return
    }
    readActiveId()
    element.addEventListener('scroll', readActiveId, { passive: true })
    return () => element.removeEventListener('scroll', readActiveId)
  }, [readActiveId, scrollRef])

  useEffect(() => {
    readActiveId()
  }, [items, readActiveId])

  useLayoutEffect(() => {
    const element = scrollRef.current
    if (!element || typeof ResizeObserver === 'undefined') {
      return
    }
    const measure = (contentWidth?: number): void => {
      if (element.clientWidth <= 0 || element.clientHeight <= 0) {
        return
      }
      const width =
        contentWidth ??
        element.getBoundingClientRect().width - (element.offsetWidth - element.clientWidth)
      setWideEnough(width >= NATIVE_CHAT_RAIL_MIN_WIDTH_PX)
      setMaxTicks(nativeChatRailTickCapacity(element.clientHeight))
    }
    measure()
    const observer = new ResizeObserver((entries) =>
      flushSync(() => measure(entries[0]?.contentRect.width))
    )
    observer.observe(element)
    return () => observer.disconnect()
  }, [scrollRef])

  const [focusId, setFocusId] = useState<string | null>(null)
  const onActivate = useCallback((id: string) => {
    clickedRef.current = id
    setActiveId(id)
  }, [])
  // The searchable list shows a row's replies, so look them up by id rather than by a hovered tick.
  const replyPreview = useCallback(
    (id: string) => botGroupRailReplyPreview(messages, id, loaded, replies),
    [messages, loaded, replies]
  )

  return useMemo(
    () => ({
      items,
      // Always list on hover, so the text filter is reachable even in a short room.
      listMode: true,
      maxTicks,
      activeId: items.length === 0 ? null : activeId,
      onActivate,
      visible: wideEnough && items.length > 0,
      previewId: null,
      previewReply: '',
      onPreview: ignorePreview,
      replyPreview,
      focusId,
      onFocusItem: setFocusId
    }),
    [items, activeId, onActivate, wideEnough, maxTicks, replyPreview, focusId]
  )
}
