import type { WorkspaceListItem } from '../worktree/workspace-list/workspace-list-types'
import type { DrawnBotEntry } from './host-bot-entries'
import { mobileBotRowNeedsYou } from './mobile-bot-row-line'

/** How many bots or groups the phone's Bots list shows before "Show more", so workspaces start on screen one. */
export const HOST_BOTS_SHOWN = 3

export type HostBotsCap = {
  /** The rows drawn while capped, ending in the "Show more" row. */
  data: WorkspaceListItem[]
  hidden: number
}

/** The first bots, plus any that need you or hold the open row, then "Show {n} more"; null when all fit. */
export function capHostBotEntries(
  entries: readonly { entry: DrawnBotEntry; items: WorkspaceListItem[] }[],
  now: number
): HostBotsCap | null {
  if (entries.length <= HOST_BOTS_SHOWN) {
    return null
  }
  const kept = entries.filter(
    ({ entry, items }, index) =>
      index < HOST_BOTS_SHOWN ||
      entry.activity.needsYou ||
      (entry.preview !== undefined &&
        mobileBotRowNeedsYou(entry.preview.needs.line, entry.preview.needs.agents, now) > 0) ||
      // A group's needs-you dot comes from its members' sessions, which its home row's status misses.
      items.some(
        (item) => item.row.isActive === true || item.view.botGroupFacts?.dot === 'permission'
      )
  )
  const hidden = entries.length - kept.length
  if (hidden === 0) {
    return null
  }
  const first = entries[0].items[0]
  return {
    data: [
      ...kept.flatMap(({ items }) => items),
      {
        // The row it borrows is never drawn; not active, so the list's scroll never targets it.
        row: { ...first.row, isActive: false },
        view: { sectionListKey: 'bots-show-more', botsShowMore: { hidden } }
      }
    ],
    hidden
  }
}
