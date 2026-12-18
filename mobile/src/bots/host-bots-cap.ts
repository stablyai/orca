import type { Section, WorkspaceListItem } from '../worktree/workspace-list/workspace-list-types'
import { visibleWithOverflow } from '../../../src/shared/list-overflow'
import type { MobileBotTreeUnit } from './host-bot-folder-rows'
import { mobileBotRowNeedsYou } from './mobile-bot-row-line'

/** How many bots or groups the phone's Bots list shows before "Show more", so workspaces start on screen one. */
export const HOST_BOTS_SHOWN = 3

export type HostBotsCap = {
  /** The rows drawn while capped, ending in the "Show more" row. */
  data: WorkspaceListItem[]
  hidden: number
}

/** The first tree units, plus any bot or room that needs you, is working or holds the open row,
 *  with their required ancestors, then "Show {n} more"; null when all fit. */
export function capHostBotEntries(
  entries: readonly MobileBotTreeUnit[],
  now: number
): HostBotsCap | null {
  if (entries.length === 0) {
    return null
  }
  const keptKeys = new Set(entries.slice(0, HOST_BOTS_SHOWN).map((entry) => entry.key))
  for (const entry of entries.slice(HOST_BOTS_SHOWN)) {
    const { drawn } = entry
    if (
      drawn &&
      (drawn.activity.signal === 'attention' ||
        (drawn.preview !== undefined &&
          mobileBotRowNeedsYou(drawn.preview.needs.line, drawn.preview.needs.agents, now) > 0) ||
        drawn.live ||
        entry.items.some((item) => item.row.isActive === true))
    ) {
      keptKeys.add(entry.key)
    }
  }
  for (const entry of entries) {
    if (keptKeys.has(entry.key)) {
      entry.parentKeys.forEach((key) => keptKeys.add(key))
    }
  }
  const { visible: kept, hiddenCount: hidden } = visibleWithOverflow(
    entries,
    HOST_BOTS_SHOWN,
    (entry) => keptKeys.has(entry.key)
  )
  if (hidden === 0) {
    return null
  }
  const first = kept.find((entry) => entry.items.length > 0)?.items[0]
  if (!first) {
    return null
  }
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
