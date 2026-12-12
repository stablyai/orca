import type { Section, WorkspaceListItem } from '../worktree/workspace-list/workspace-list-types'
import type { DrawnBotEntry } from './host-bot-entries'

/** How many bots or groups the phone's Bots list shows before "Show more", so workspaces start on screen one. */
export const HOST_BOTS_SHOWN = 3

export type HostBotsCap = {
  /** The rows drawn while capped, ending in the "Show more" row. */
  data: WorkspaceListItem[]
  hidden: number
}

type BotEntryRows = { entry: DrawnBotEntry; items: WorkspaceListItem[] }

/** The first bots, plus any that need you, are working or hold the open row, then "Show {n} more"; null when all fit. */
export function capHostBotEntries(
  entries: readonly BotEntryRows[],
  keepRecentPrefix: boolean
): HostBotsCap | null {
  if (entries.length <= HOST_BOTS_SHOWN) {
    return null
  }
  const keeps = ({ entry, items }: BotEntryRows, index: number) =>
    index < HOST_BOTS_SHOWN ||
    entry.activity.signal === 'attention' ||
    entry.live ||
    items.some((item) => item.row.isActive === true)
  // Keep the newer rows above any live exception that needs to stay visible.
  const lastKept = keepRecentPrefix ? entries.findLastIndex(keeps) : -1
  const kept = keepRecentPrefix ? entries.slice(0, lastKept + 1) : entries.filter(keeps)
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

/** The Bots sections a list draws: capped on a phone until "Show more", whole in a sidebar or wide layout. */
export function drawnHostBotSections(
  bots: { sections: Section[]; capped?: HostBotsCap },
  capBots: boolean,
  shownAll: boolean
): Section[] {
  const { capped } = bots
  return capped && capBots && !shownAll
    ? bots.sections.map((section) => ({ ...section, data: capped.data }))
    : bots.sections
}
