// The native chat rail's state for a group room, read from the room's own virtualized rows.

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import type { BotGroupMessage } from '../../../../shared/bots/bot-group'
import type { NativeChatMessage } from '../../../../shared/native-chat/native-chat-types'
import {
  NATIVE_CHAT_RAIL_MAX_TICKS,
  nativeChatRailTickCapacity,
  type NativeChatRailItem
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

export function useBotGroupMessageRail({
  scrollRef,
  listRef,
  messages,
  ownerRows,
  hasEarlier
}: {
  scrollRef: React.RefObject<HTMLDivElement | null>
  listRef: React.RefObject<BotGroupMessageListHandle | null>
  messages: readonly TimelineMessage[]
  ownerRows: ReadonlyMap<string, NativeChatMessage>
  /** Older history exists above the loaded window, so the list should offer it. */
  hasEarlier: boolean
}): NativeChatMessageRailState {
  const [activeId, setActiveId] = useState<string | null>(null)
  const [wideEnough, setWideEnough] = useState(true)
  const [maxTicks, setMaxTicks] = useState(NATIVE_CHAT_RAIL_MAX_TICKS)

  const previousItemsRef = useRef<readonly NativeChatRailItem[]>([])
  const items = useMemo(
    () => buildBotGroupRailItems(messages, ownerRows, previousItemsRef.current),
    [messages, ownerRows]
  )
  useEffect(() => {
    previousItemsRef.current = items
  }, [items])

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
      const top = list.rowTop(clicked)
      if (top !== null && Math.abs(top - element.scrollTop) <= ACTIVE_FOLD_SLACK_PX + 1) {
        return
      }
      clickedRef.current = null
    }
    const current = items
    const atEnd = element.scrollTop + element.clientHeight >= element.scrollHeight - 2
    if (atEnd) {
      setActiveId(current.at(-1)?.id ?? null)
      return
    }
    const fold = element.scrollTop + ACTIVE_FOLD_SLACK_PX
    let active = current[0]!.id
    for (const item of current) {
      const top = list.rowTop(item.id)
      if (top === null) {
        continue
      }
      if (top <= fold) {
        active = item.id
      } else {
        break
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

  const [previewId, setPreviewId] = useState<string | null>(null)
  const [focusId, setFocusId] = useState<string | null>(null)
  const onActivate = useCallback((id: string) => {
    clickedRef.current = id
    setActiveId(id)
  }, [])
  const previewReply = useMemo(
    () => (previewId === null ? '' : botGroupRailReplyPreview(messages, previewId)),
    [messages, previewId]
  )

  return useMemo(
    () => ({
      items,
      // Older unloaded history is reached from the searchable list, so offer it even for short rooms.
      listMode: items.length > maxTicks || (hasEarlier && items.length > 0),
      maxTicks,
      activeId: items.length === 0 ? null : activeId,
      onActivate,
      visible: wideEnough && items.length > 0,
      previewId,
      previewReply,
      onPreview: setPreviewId,
      focusId,
      onFocusItem: setFocusId
    }),
    [
      items,
      activeId,
      onActivate,
      wideEnough,
      maxTicks,
      previewId,
      previewReply,
      focusId,
      hasEarlier
    ]
  )
}
