import {
  arrangeBotSidebarEntries,
  DEFAULT_BOT_SIDEBAR_VIEW,
  type BotSidebarSortBy,
  type BotSidebarEntryActivity
} from '../../../../src/shared/bots/sidebar/bot-sidebar-view'
import { sortBotsBySidebarOrder } from '../../../../src/shared/bots/workspaces/bot-homes'
import type { HomeBotRow } from './home-bot-row-views'
import type { HomeBotFolder, HomeBotFolderSource, HomeBotRootItem } from './home-bot-folders'

/** Home's Bots order: Recent as it always was, Name or Agent Activity over every computer, or each
 *  computer's own order (Manual or its Sort by). */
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
  /** Each row's desktop, by row key, where a relay shows a desktop's row. */
  desktopOf: ReadonlyMap<string, string>
  /** Each computer's own Bot options sort. */
  sortByOf: (pairedHostId: string) => BotSidebarSortBy | undefined
}

// A relay can replace a desktop's route while its folders still belong to the original host.
export function homeBotComputerIds(source: HomeBotFolderSource): string[] {
  return [...source.hostNames.keys()]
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

/** One computer's block: its folders in the desktop's order, then its loose rows. Manual follows the
 *  desktop's root order; rows the root does not name yet go right after the leading folders, as the
 *  desktop puts them. */
function arrangeComputer(
  list: readonly OwnerRow[],
  pairedHostId: string,
  mode: 'manual' | 'computer',
  source: HomeBotsOrderSource
): OwnerRow[] {
  const sortBy: BotSidebarSortBy =
    mode === 'computer' ? (source.sortByOf(pairedHostId) ?? 'manual') : 'manual'
  const block = source.folders.filter((folder) => folder.pairedHostId === pairedHostId)
  const byKey = new Map(list.map((row) => [row.key, row]))
  const root = sortBy === 'manual' ? (source.roots.get(pairedHostId) ?? []) : []
  const known = new Set(block.flatMap((folder) => folder.keys))
  for (const item of root) {
    if ('key' in item) {
      known.add(item.key)
    }
  }
  const placed = new Set<string>()
  const out: OwnerRow[] = []
  const emit = (rows: readonly OwnerRow[]) => {
    for (const row of rows) {
      if (!placed.has(row.key)) {
        placed.add(row.key)
        out.push(row)
      }
    }
  }
  const emitFolder = (folder: HomeBotFolder) => {
    const members = folder.keys.flatMap((key) => byKey.get(key) ?? [])
    emit(sortBy === 'manual' ? members : arrangeOwners(members, sortBy))
  }
  let unnamedEmitted = false
  const emitUnnamed = () => {
    if (!unnamedEmitted) {
      unnamedEmitted = true
      emit(
        arrangeOwners(
          list.filter((row) => !known.has(row.key)),
          sortBy
        )
      )
    }
  }
  for (const item of root) {
    if ('folder' in item) {
      const folder = block.find((candidate) => candidate.id === item.folder)
      if (folder) {
        emitFolder(folder)
      }
      continue
    }
    emitUnnamed()
    const row = byKey.get(item.key)
    if (row) {
      emit([row])
    }
  }
  for (const folder of block) {
    emitFolder(folder)
  }
  emitUnnamed()
  return out
}

/** Home's rows in one Bots order. Recent returns `rows` as they are. Name and Agent Activity list every
 *  folder first (computer order, then the desktop's), then all loose rows together. Manual and Same as
 *  computer keep each computer's block. Shared agents, which no computer's list holds, stay last. */
export function orderHomeBotRows(
  rows: readonly HomeBotRow[],
  mode: HomeBotsSortMode,
  source: HomeBotsOrderSource
): readonly HomeBotRow[] {
  if (mode === 'recent') {
    return rows
  }
  const shared: HomeBotRow[] = []
  const owners: OwnerRow[] = []
  for (const row of rows) {
    if (row.kind === 'shared') {
      shared.push(row)
    } else {
      owners.push(row)
    }
  }
  const folderOf = new Map<string, HomeBotFolder>()
  for (const folder of source.folders) {
    for (const key of folder.keys) {
      folderOf.set(key, folder)
    }
  }
  const ids = [...new Set([...source.computers, ...owners.map((row) => row.pairedHostId)])]
  if (mode === 'smart' || mode === 'name') {
    const byKey = new Map(owners.map((row) => [row.key, row]))
    const placed = new Set<string>()
    const folders: OwnerRow[] = []
    for (const id of ids) {
      for (const folder of source.folders) {
        if (folder.pairedHostId === id) {
          const members = folder.keys.flatMap((key) => byKey.get(key) ?? [])
          members.forEach((row) => placed.add(row.key))
          folders.push(...arrangeOwners(members, mode))
        }
      }
    }
    const loose = owners.filter((row) => !placed.has(row.key))
    return [...folders, ...arrangeOwners(loose, mode), ...shared]
  }
  const byBlock = new Map<string, OwnerRow[]>()
  for (const row of owners) {
    const block =
      folderOf.get(row.key)?.pairedHostId ?? source.desktopOf.get(row.key) ?? row.pairedHostId
    byBlock.set(block, [...(byBlock.get(block) ?? []), row])
  }
  const ordered: OwnerRow[] = []
  for (const id of new Set([...ids, ...byBlock.keys()])) {
    const list = byBlock.get(id)
    if (list) {
      ordered.push(...arrangeComputer(list, id, mode, source))
    }
  }
  return [...ordered, ...shared]
}
