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

/** The first bots, plus any that need you, are working or hold the open row, then "Show {n} more"; null when all fit. */
export function capHostBotEntries(
  entries: readonly { entry: DrawnBotEntry; items: WorkspaceListItem[] }[],
  now: number
): HostBotsCap | null {
  const isPriority = ({ entry, items }: { entry: DrawnBotEntry; items: WorkspaceListItem[] }) =>
    entry.activity.signal === 'attention' ||
    (entry.preview !== undefined &&
      mobileBotRowNeedsYou(entry.preview.needs.line, entry.preview.needs.agents, now) > 0) ||
    entry.live ||
    items.some((item) => item.row.isActive === true)

  // Retain the parent Squad header whenever a depth-1 member is kept so it never renders orphaned.
  const requiredParentSquadKeys = new Set<string>()
  for (let index = 0; index < entries.length; index += 1) {
    const candidate = entries[index]!
    if (candidate.entry.parentSquadKey && (index < HOST_BOTS_SHOWN || isPriority(candidate))) {
      requiredParentSquadKeys.add(candidate.entry.parentSquadKey)
    }
  }

  const { visible: kept, hiddenCount: hidden } = visibleWithOverflow(
    entries,
    HOST_BOTS_SHOWN,
    (candidate) => isPriority(candidate) || requiredParentSquadKeys.has(candidate.entry.hostKey)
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
