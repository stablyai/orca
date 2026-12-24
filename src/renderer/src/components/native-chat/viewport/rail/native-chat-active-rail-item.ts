// Resolve ticks from virtual offsets because windowed rows may have no DOM; all offsets share scrollTop’s coordinate space.

import {
  ALIGN_ARRIVED_PX,
  isNearBottom,
  NATIVE_CHAT_FOLLOW_REARM_PX,
  type ScrollGeometry
} from '../scroll/native-chat-autoscroll'
import type { NativeChatRailItem } from './native-chat-message-rail-items'

type NativeChatRailTick = Pick<NativeChatRailItem, 'id' | 'slotIndex'>

export type NativeChatRailVirtualItem = {
  index: number
  start: number
  end: number
}

export type NativeChatRailSlot = {
  turnKey: string | undefined
}

export function adjacentNativeChatRailItem({
  items,
  virtualItems,
  viewport,
  direction,
  pendingId,
  landed
}: {
  items: readonly NativeChatRailItem[]
  virtualItems: readonly NativeChatRailVirtualItem[]
  viewport: ScrollGeometry
  direction: -1 | 1
  pendingId: string | null
  landed: { id: string; scrollTop: number } | null
}): NativeChatRailItem | undefined {
  // Repeated jumps can share an offset while paging, inside a fold or at the end.
  const { scrollTop } = viewport
  const anchorId =
    pendingId ??
    (landed && Math.abs(scrollTop - landed.scrollTop) <= ALIGN_ARRIVED_PX ? landed.id : null)
  const anchor = anchorId === null ? -1 : items.findIndex((item) => item.id === anchorId)
  if (anchor !== -1) {
    return items[anchor + direction]
  }

  // Read the live top edge even before the rail's idle highlight catches up.
  if (virtualItems.length === 0) {
    return
  }
  if (direction === 1) {
    if (isNearBottom(viewport, ALIGN_ARRIVED_PX)) {
      return
    }
    const row = virtualItems.findLast((item) => item.start <= scrollTop + ALIGN_ARRIVED_PX)
    return items.find((item) => item.slotIndex !== null && item.slotIndex > (row?.index ?? -1))
  }
  const row = virtualItems.findLast((item) => item.start < scrollTop - ALIGN_ARRIVED_PX)
  return items.findLast((item) => item.slotIndex === null || item.slotIndex <= (row?.index ?? -1))
}

function railTickOf(
  slots: readonly NativeChatRailSlot[],
  ticks: readonly NativeChatRailTick[],
  index: number
): string | null {
  const loaded = ticks.findLast((tick) => tick.slotIndex !== null && tick.slotIndex <= index)
  if (loaded) {
    return loaded.id
  }
  // A page can start mid-reply, or with activity that has no prompt of its own.
  const turnKey = slots[index]?.turnKey
  return (
    ticks.find((tick) => tick.id === turnKey)?.id ??
    ticks.findLast((tick) => tick.slotIndex === null)?.id ??
    ticks[0]?.id ??
    null
  )
}

export function findActiveNativeChatRailItem({
  slots,
  ticks,
  virtualItems,
  scrollTop,
  clientHeight,
  scrollHeight,
  previousActiveId
}: {
  slots: readonly NativeChatRailSlot[]
  /** Older outline items followed by loaded prompts in slot order. */
  ticks: readonly NativeChatRailTick[]
  virtualItems: readonly NativeChatRailVirtualItem[]
  scrollTop: number
  clientHeight: number
  scrollHeight: number
  previousActiveId: string | null
}): string | null {
  if (virtualItems.length === 0) {
    return previousActiveId
  }

  // Use the narrow follow band for newest-turn highlighting; near-end jumps must still light their own prompt.
  const atBottom = scrollHeight - clientHeight - scrollTop <= NATIVE_CHAT_FOLLOW_REARM_PX
  if (atBottom) {
    const last = virtualItems.at(-1)
    return last === undefined ? previousActiveId : railTickOf(slots, ticks, last.index)
  }

  let fold: NativeChatRailVirtualItem | undefined
  for (const item of virtualItems) {
    if (item.start <= scrollTop && (fold === undefined || item.start > fold.start)) {
      fold = item
    }
  }
  // Above all mounted rows, use the first virtual row as the nearest fold.
  if (fold === undefined) {
    return railTickOf(slots, ticks, virtualItems[0]?.index ?? -1)
  }
  // A fold beyond the virtual window is stale; retain the previous tick until commit catches up.
  // A mounted next row means the top edge rests in the gap below the fold, which the fold still owns.
  if (fold.end <= scrollTop && !virtualItems.some((item) => item.index === fold.index + 1)) {
    return previousActiveId
  }
  return railTickOf(slots, ticks, fold.index)
}
