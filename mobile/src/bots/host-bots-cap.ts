import type { Section, WorkspaceListItem } from '../worktree/workspace-list/workspace-list-types'
import { visibleWithOverflow } from '../../../src/shared/list-overflow'
import type { DrawnBotEntry } from './host-bot-entries'
import { mobileBotRowNeedsYou } from './mobile-bot-row-line'

/** How many bots or groups the phone's Bots list shows before "Show more", so workspaces start on screen one. */
export const HOST_BOTS_SHOWN = 3

export type HostBotsCap = {
  /** The rows drawn while capped, ending in the "Show more" row. */
  data: WorkspaceListItem[]
  hidden: number
}

export function hostBotNeedsAttention(entry: DrawnBotEntry, now: number): boolean {
  return (
    entry.activity.signal === 'attention' ||
    (entry.preview !== undefined &&
      mobileBotRowNeedsYou(entry.preview.needs.line, entry.preview.needs.agents, now) > 0)
  )
}

/** The first bots, plus any that need you, are working or hold the open row, then "Show {n} more"; null when all fit. */
export function capHostBotEntries(
  entries: readonly { entry: DrawnBotEntry; items: WorkspaceListItem[] }[],
  now: number,
  pinnedCount = 0
): HostBotsCap | null {
  const { visible: kept, hiddenCount: hidden } = visibleWithOverflow(
    entries,
    Math.max(HOST_BOTS_SHOWN, pinnedCount),
    ({ entry, items }) =>
      hostBotNeedsAttention(entry, now) ||
      entry.live ||
      items.some((item) => item.row.isActive === true)
  )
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
