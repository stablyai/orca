import {
  arrangeBotSidebarEntries,
  DEFAULT_BOT_SIDEBAR_VIEW,
  type BotSidebarSortBy,
  type BotSidebarEntryActivity
} from '../../../../src/shared/bots/bot-sidebar-view'
import { sortBotsBySidebarOrder } from '../../../../src/shared/bots/bot-homes'
import type { HomeBotRow } from './home-bot-row-views'

/** Home's Bots order: Recent as it always was, a desktop sort across every computer, or each computer's own order. */
export type HomeBotsSortMode = 'recent' | 'smart' | 'name' | 'manual' | 'computer'

export const HOME_BOTS_SORT_MODES: readonly HomeBotsSortMode[] = [
  'recent',
  'smart',
  'name',
  'manual',
  'computer'
]

type OwnerRow = Extract<HomeBotRow, { kind: 'bot' | 'group' }>

function arrangeOwners(rows: readonly OwnerRow[], sortBy: BotSidebarSortBy): OwnerRow[] {
  const saved = sortBotsBySidebarOrder(
    rows.map((row) =>
      row.kind === 'bot'
        ? {
            row,
            kind: 'bot' as const,
            bot: row.bot,
            sidebarOrder: row.bot.sidebarOrder,
            createdAt: row.bot.createdAt
          }
        : {
            row,
            kind: 'group' as const,
            group: row.group,
            sidebarOrder: row.group.sidebarOrder,
            createdAt: row.group.createdAt
          }
    )
  )
  return arrangeBotSidebarEntries(
    saved,
    { ...DEFAULT_BOT_SIDEBAR_VIEW, sortBy },
    ({ row }): BotSidebarEntryActivity => ({
      signal:
        row.needsYou > 0 || (row.kind === 'bot' && row.dot === 'permission')
          ? 'attention'
          : row.unread
            ? 'unread'
            : row.dot === 'working'
              ? 'working'
              : null,
      activityAt: row.activityAt,
      asleep: false
    })
  ).map((entry) => entry.row)
}

/** Home's rows in one Bots order. Recent returns `rows` as they are; shared agents, which no computer's
 *  list holds, stay last in their Recent order. `sortByOf` is each computer's own Sort by. */
export function orderHomeBotRows(
  rows: readonly HomeBotRow[],
  mode: HomeBotsSortMode,
  computers: readonly string[],
  sortByOf: (computerKey: string) => BotSidebarSortBy | undefined
): readonly HomeBotRow[] {
  if (mode === 'recent') {
    return rows
  }
  const owners: OwnerRow[] = []
  const shared: HomeBotRow[] = []
  for (const row of rows) {
    if (row.kind === 'shared') {
      shared.push(row)
    } else {
      owners.push(row)
    }
  }
  if (mode === 'smart' || mode === 'name') {
    return [...arrangeOwners(owners, mode), ...shared]
  }
  const byComputer = new Map<string, OwnerRow[]>()
  for (const row of owners) {
    const list = byComputer.get(row.computerKey) ?? []
    list.push(row)
    byComputer.set(row.computerKey, list)
  }
  const ordered: HomeBotRow[] = []
  for (const key of [...computers, ...byComputer.keys()]) {
    const list = byComputer.get(key)
    if (!list) {
      continue
    }
    byComputer.delete(key)
    const sortBy = mode === 'manual' ? 'manual' : (sortByOf(key) ?? 'manual')
    ordered.push(...arrangeOwners(list, sortBy))
  }
  return [...ordered, ...shared]
}
