import type { Section, WorkspaceListItem } from '../worktree/workspace-list/workspace-list-types'
import { visibleWithOverflow } from '../../../src/shared/list-overflow'
import type { DrawnBotEntry } from './host-bot-entries'
import { mobileBotRowNeedsYou } from './mobile-bot-row-line'

/** How many bots or groups the phone's Bots list shows before "Show more", so workspaces start on screen one. */
const HOST_BOTS_SHOWN = 3

export type HostBotsCap = {
  /** The rows drawn while capped, ending in the "Show more" row. */
  data: WorkspaceListItem[]
  hidden: number
}

/** The first bots, plus any that need you, are working or hold the open row, then "Show {n} more"; null when all fit. */
export function capHostBotEntries(
  entries: readonly { entry: DrawnBotEntry; items: WorkspaceListItem[] }[],
  now: number,
  /** Rows drawn last time, which stay until a live read says what each bot is doing. */
  held?: ReadonlyMap<string, number>
): HostBotsCap | null {
  const { visible: kept, hiddenCount: hidden } = visibleWithOverflow(
    entries,
    HOST_BOTS_SHOWN,
    ({ entry, items }) =>
      entry.activity.signal === 'attention' ||
      (entry.preview !== undefined &&
        mobileBotRowNeedsYou(entry.preview.needs.line, entry.preview.needs.agents, now) > 0) ||
      entry.live ||
      held?.has(items[0]?.view.sectionListKey ?? '') ||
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
