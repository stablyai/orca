import { pinnedBotSidebarEntriesFirst } from '../../../../shared/bots/bot-sidebar-view'
import type { BotSidebarSelectionEntry } from './use-bot-sidebar-selection'

/** `entries` as a drop's preview orders them, pinned rows still first: a pin landing mid-preview
 *  must not let the preview put an unpinned row above one. */
export function orderedByPreview<E extends BotSidebarSelectionEntry>(
  entries: readonly E[],
  ids: readonly string[]
): E[] {
  const rank = new Map(ids.map((id, index) => [id, index]))
  return pinnedBotSidebarEntriesFirst(
    entries.toSorted((a, b) => (rank.get(a.id) ?? Infinity) - (rank.get(b.id) ?? Infinity))
  )
}
