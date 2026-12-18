import type { Range } from '@tanstack/react-virtual'
import { extractPinnedVirtualRange } from '@/lib/list-interaction/pinned-virtual-range'
import type { BotSidebarListRow } from '../../../../shared/bots/bot-sidebar-group-rows'
import type { SidebarBotsRevealTarget } from '../../../../shared/sidebar-list/sidebar-reveal-target'
import { findBotsRevealElement } from './bots-sidebar-reveal-dom'

// Palette and sidebar reveal share the scroller associated with the mounted Bots list.
export const botSidebarVirtualScrollers = new WeakMap<HTMLElement, (id: string) => boolean>()

export function openMemberIds(row: BotSidebarListRow<unknown, unknown, unknown>): string[] {
  return row.kind === 'group' && row.open ? row.members.map((member) => member.id) : []
}

/** A member's reveal or preview mounts the first open group that draws it. */
export function getBotSidebarIndexById<Entry extends { id: string }>(
  entries: readonly Entry[],
  nestedIds?: (entry: Entry) => readonly string[]
): Map<string, number> {
  const byId = new Map(entries.map(({ id }, index) => [id, index]))
  entries.forEach((entry, index) => {
    for (const id of nestedIds?.(entry) ?? []) {
      if (!byId.has(id)) {
        byId.set(id, index)
      }
    }
  })
  return byId
}

export function getBotSidebarVirtualIndexes(
  range: Range,
  indexById: ReadonlyMap<string, number>,
  pins: {
    draggingId: string | null
    revealId?: string
    focusedId: string | null
    previewId?: string
  }
): number[] {
  const { draggingId, revealId, focusedId, previewId } = pins
  return extractPinnedVirtualRange(
    range,
    [draggingId, revealId, focusedId, previewId].map((id) => (id ? indexById.get(id) : undefined))
  )
}

export function seekDistantBotSidebarRow(
  list: HTMLElement,
  target: SidebarBotsRevealTarget
): boolean {
  const seek = botSidebarVirtualScrollers.get(list)
  if (!seek) {
    return false
  }
  const row = findBotsRevealElement(list, target, 1)
  const distant =
    !row ||
    Math.abs(row.getBoundingClientRect().top - list.getBoundingClientRect().top) >
      list.clientHeight * 2
  return distant && seek(target.entryKey)
}
