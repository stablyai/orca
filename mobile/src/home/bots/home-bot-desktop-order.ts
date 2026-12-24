import {
  arrangeBotSidebarEntries,
  DEFAULT_BOT_SIDEBAR_VIEW,
  type BotSidebarSortBy,
  type BotSidebarEntryActivity
} from '../../../../src/shared/bots/bot-sidebar-view'
import { sortBotsBySidebarOrder } from '../../../../src/shared/bots/bot-homes'
import type { HomeBotRow } from './home-bot-row-views'
import type { HomeBotFolder, HomeBotRootItem } from './home-bot-folders'

/** Home's Bots order: Recent as it always was, or each paired computer's bots in its own sort, folders first. */
export type HomeBotsSortMode = 'recent' | 'smart' | 'name' | 'manual' | 'computer'

export const HOME_BOTS_SORT_MODES: readonly HomeBotsSortMode[] = [
  'recent',
  'smart',
  'name',
  'manual',
  'computer'
]

type OwnerRow = Extract<HomeBotRow, { kind: 'bot' | 'group' }>

export type HomeBotsOrderSource = {
  /** Paired computers in Home's order. */
  computers: readonly string[]
  folders: readonly HomeBotFolder[]
  /** Each computer's root order from its desktop; absent from an older one. */
  roots: ReadonlyMap<string, readonly HomeBotRootItem[]>
  /** Each computer's own Bot options sort. */
  sortByOf: (pairedHostId: string) => BotSidebarSortBy | undefined
}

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
        row.needsYou > 0 || row.dot === 'permission'
          ? 'attention'
          : row.unread
            ? 'unread'
            : row.dot === 'working' || ('line' in row && row.line?.kind === 'workingElsewhere')
              ? 'working'
              : null,
      activityAt: row.activityAt,
      asleep: false
    })
  ).map((entry) => entry.row)
}

/** One paired computer's rows: its folders first, in the desktop's order, then the rest. Manual follows the
 *  desktop's root order when it sent one, so loose bots and folders sit where the desktop puts them. */
function arrangeComputer(
  list: readonly OwnerRow[],
  pairedHostId: string,
  mode: HomeBotsSortMode,
  source: HomeBotsOrderSource
): OwnerRow[] {
  const sortBy: BotSidebarSortBy =
    mode === 'computer'
      ? (source.sortByOf(pairedHostId) ?? 'manual')
      : mode === 'manual'
        ? 'manual'
        : mode
  const byKey = new Map(list.map((row) => [row.key, row]))
  const placed = new Set<string>()
  const out: OwnerRow[] = []
  const folders = source.folders.filter((folder) => folder.pairedHostId === pairedHostId)
  const emitted = new Set<string>()
  const emitFolder = (folder: HomeBotFolder) => {
    if (emitted.has(folder.id)) {
      return
    }
    emitted.add(folder.id)
    const members: OwnerRow[] = []
    for (const key of folder.keys) {
      const row = byKey.get(key)
      if (row && !placed.has(key)) {
        placed.add(key)
        members.push(row)
      }
    }
    out.push(...(sortBy === 'manual' ? members : arrangeOwners(members, sortBy)))
  }
  const root = sortBy === 'manual' ? source.roots.get(pairedHostId) : undefined
  for (const item of root ?? []) {
    if ('folder' in item) {
      const folder = folders.find((candidate) => candidate.id === item.folder)
      if (folder) {
        emitFolder(folder)
      }
    } else {
      const row = byKey.get(item.key)
      if (row && !placed.has(row.key)) {
        placed.add(row.key)
        out.push(row)
      }
    }
  }
  for (const folder of folders) {
    emitFolder(folder)
  }
  const loose = list.filter((row) => !placed.has(row.key))
  return [...out, ...arrangeOwners(loose, sortBy)]
}

/** Home's rows in one Bots order. Recent returns `rows` as they are; otherwise each paired computer's rows
 *  run as one block in Home's computer order, and shared agents, which no computer's list holds, stay last. */
export function orderHomeBotRows(
  rows: readonly HomeBotRow[],
  mode: HomeBotsSortMode,
  source: HomeBotsOrderSource
): readonly HomeBotRow[] {
  if (mode === 'recent') {
    return rows
  }
  const shared: HomeBotRow[] = []
  const byComputer = new Map<string, OwnerRow[]>()
  for (const row of rows) {
    if (row.kind === 'shared') {
      shared.push(row)
      continue
    }
    const list = byComputer.get(row.pairedHostId) ?? []
    list.push(row)
    byComputer.set(row.pairedHostId, list)
  }
  const ordered: HomeBotRow[] = []
  for (const id of [...source.computers, ...byComputer.keys()]) {
    const list = byComputer.get(id)
    if (!list) {
      continue
    }
    byComputer.delete(id)
    ordered.push(...arrangeComputer(list, id, mode, source))
  }
  return [...ordered, ...shared]
}
