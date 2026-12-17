import type { Range } from '@tanstack/react-virtual'
import { extractPinnedVirtualRange } from '@/lib/list-interaction/pinned-virtual-range'
import type { SidebarBotsRevealTarget } from '../../../../shared/sidebar-list/sidebar-reveal-target'
import { findBotsRevealElement } from './bots-sidebar-reveal-dom'

// Palette and sidebar reveal share the scroller associated with the mounted Bots list.
export const botSidebarVirtualScrollers = new WeakMap<HTMLElement, (id: string) => boolean>()

let pinNewFolderRow: (rowId: string) => void = () => {}

export function bindNewFolderRowPin(pin: (rowId: string) => void): void {
  pinNewFolderRow = pin
}

export function pinCreatedBotSidebarFolder(rowId: string): void {
  pinNewFolderRow(rowId)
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
