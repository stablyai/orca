// How far each Items group is open past its first rows, until Orca restarts: opening an item or another
// chat unmounts the list.
import { botSidebarEntryKey } from '../../hosts/bot-sidebar-entry-keys'

export const shownBotItemGroupRows = new Map<string, number>()

/** A panel's list by its bot or group and what it shows (person, filter or scope). */
export const botItemsListKey = (
  owner: Parameters<typeof botSidebarEntryKey>[0],
  ...view: unknown[]
): string =>
  // Ids picked in another order are the same filter.
  `${botSidebarEntryKey(owner)}\n${JSON.stringify(view, (_, value) => (Array.isArray(value) && value !== view ? value.toSorted() : value))}`

/** `liveKeys`: the sidebar's keys of the bots and groups still listed. */
export function pruneBotItemGroupRows(liveKeys: ReadonlySet<string>): void {
  for (const key of shownBotItemGroupRows.keys()) {
    if (!liveKeys.has(key.split('\n', 1)[0]!)) {
      shownBotItemGroupRows.delete(key)
    }
  }
}
