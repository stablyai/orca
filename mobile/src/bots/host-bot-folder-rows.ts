import type { BotGroup } from '../../../src/shared/bots/bot-group'
import {
  getBotSidebarFolderGroupKey,
  type BotSidebarFolderState
} from '../../../src/shared/bots/bot-sidebar-folders'
import {
  botSidebarFolderRowId,
  buildBotSidebarFolderRows,
  getBotSidebarMemberships,
  type BotSidebarTreeRow
} from '../../../src/shared/bots/bot-sidebar-folder-rows'
import { getBotSidebarGroupFoldKey } from '../../../src/shared/bots/bot-sidebar-group-parents'
import { LOCAL_EXECUTION_HOST_ID } from '../../../src/shared/execution-host/execution-host'
import type { WorkspaceListItem } from '../worktree/workspace-list/workspace-list-types'
import type { MobileBotSidebarFold } from './bot-sidebar-fold-store'
import { mobileBotSidebarFoldKey } from './bot-sidebar-fold-store'
import type { DrawnBotEntry } from './host-bot-entries'
import type { ListedBot } from './host-bots-operations'
import type { HostBotListing } from './host-bot-listing'
import { mobileBotAvatarSource } from './host-bot-row-facts'
import { buildMobileBotFolderView } from './host-bot-folder-stats'

export type MobileBotTreeUnit = {
  key: string
  kind: 'folder' | 'entry' | 'member'
  depth: number
  parentKeys: readonly string[]
  /** The bot or room drawn for an entry unit; folders and members borrow another row. */
  drawn?: DrawnBotEntry
  items: WorkspaceListItem[]
}

type ProjectedSidebarEntry =
  | { kind: 'bot'; id: string; bot: ListedBot; home: DrawnBotEntry }
  | { kind: 'group'; id: string; group: BotGroup; home: DrawnBotEntry }

const LOCAL_PREFIX = `${LOCAL_EXECUTION_HOST_ID}/`

function localGroupParents(parents: BotSidebarFolderState['groupParents']): Record<string, string> {
  const local: Record<string, string> = {}
  for (const [key, parentKey] of Object.entries(parents)) {
    if (key.startsWith(LOCAL_PREFIX) && parentKey.startsWith(LOCAL_PREFIX)) {
      local[key] = parentKey
    }
  }
  return local
}

function treeRowKey(row: BotSidebarTreeRow<ProjectedSidebarEntry>): string {
  return row.kind === 'entry' ? row.entry.id : row.id
}

/** Mobile's Bot tree: the paired computer's folders and rooms organize local entries; servers stay flat. */
export function buildMobileBotEntryRows(args: {
  arranged: readonly DrawnBotEntry[]
  listings: readonly HostBotListing[]
  pairedHostId: string
  folderState: BotSidebarFolderState
  folderFolds: Readonly<Record<string, MobileBotSidebarFold>>
  hierarchy: boolean
  /** The clock for a folded folder's needs-you count; defaults to now. */
  now?: number
}): MobileBotTreeUnit[] {
  const { arranged, listings, pairedHostId, folderState, folderFolds, hierarchy } = args
  const now = args.now ?? Date.now()
  const botsByKey = new Map<string, ListedBot>()
  const groupsByKey = new Map<string, BotGroup>()
  const memberKeysByGroup = new Map<string, string[]>()
  for (const listing of listings) {
    if (listing.kind !== 'listed') {
      continue
    }
    for (const bot of listing.bots) {
      botsByKey.set(`${listing.hostId}/${bot.id}`, bot)
    }
    for (const group of listing.groups ?? []) {
      const groupKey = `${listing.hostId}/${group.id}`
      groupsByKey.set(groupKey, group)
      if (listing.hostId === LOCAL_EXECUTION_HOST_ID) {
        memberKeysByGroup.set(
          groupKey,
          group.members.map((member) => `${listing.hostId}/${member.botId}`)
        )
      }
    }
  }
  const entries = arranged.flatMap((home): ProjectedSidebarEntry[] => {
    if (home.entry.kind === 'bot') {
      const bot = botsByKey.get(home.hostKey)
      return bot ? [{ kind: 'bot', id: home.hostKey, bot, home }] : []
    }
    const group = groupsByKey.get(home.hostKey)
    return group ? [{ kind: 'group', id: home.hostKey, group, home }] : []
  })
  const folded = (foldKey: string): boolean =>
    folderFolds[mobileBotSidebarFoldKey(pairedHostId, foldKey)] === 'folded'
  const {
    placements,
    pathOf: folderPathOf,
    stats: folderStats
  } = buildMobileBotFolderView(
    entries.map((entry) => entry.home),
    folderState,
    now
  )
  const rows = buildBotSidebarFolderRows({
    entries,
    folders: hierarchy ? folderState.folders : [],
    folderPlacements: hierarchy ? placements : {},
    groupParents: hierarchy ? localGroupParents(folderState.groupParents) : {},
    groupsByMember: hierarchy ? getBotSidebarMemberships(memberKeysByGroup) : new Map(),
    isExpanded: (folderId) => !folded(getBotSidebarFolderGroupKey(folderId)),
    isGroupExpanded: (groupKey) => !folded(getBotSidebarGroupFoldKey(groupKey))
  })
  const fallback = arranged[0]?.items[0]
  const units: MobileBotTreeUnit[] = []
  const ancestry: { depth: number; key: string }[] = []
  for (const row of rows) {
    while (ancestry.at(-1) && ancestry.at(-1)!.depth >= row.depth) {
      ancestry.pop()
    }
    const parentKeys = ancestry.map(({ key }) => key)
    const key = treeRowKey(row)
    ancestry.push({ depth: row.depth, key })
    const divider = row.depth === 0 && units.length > 0
    if (row.kind === 'folder') {
      units.push({ key, kind: 'folder', depth: row.depth, parentKeys, items: [] })
      continue
    }
    if (row.kind === 'member') {
      if (row.entry.kind !== 'bot') {
        continue
      }
      const anchor: WorkspaceListItem | undefined = row.entry.home.items[0]
      if (!anchor) {
        continue
      }
      units.push({
        key,
        kind: 'member',
        depth: row.depth,
        parentKeys,
        items: [
          {
            row: anchor.row,
            view: {
              sectionListKey: `bot-member:${pairedHostId}:${row.id}`,
              botTreeDepth: row.depth,
              botMember: {
                botId: row.entry.bot.id,
                name: row.entry.bot.name,
                avatar: mobileBotAvatarSource(row.entry.bot),
                chatSessionId: row.entry.bot.chatSessionId ?? null
              }
            }
          }
        ]
      })
      continue
    }
    const revealPath = !hierarchy && row.entry.kind === 'bot' ? folderPathOf(row.entry.id) : null
    const items = row.entry.home.items.map((item, index) => {
      const groupFacts =
        index === 0 && row.entry.kind === 'group' && item.view.botGroupFacts
          ? {
              ...item.view.botGroupFacts,
              hostKey: pairedHostId,
              foldKey: getBotSidebarGroupFoldKey(row.entry.id),
              ...(row.expanded === undefined ? {} : { expanded: row.expanded })
            }
          : null
      const botFacts =
        index === 0 && revealPath && item.view.botFacts
          ? { ...item.view.botFacts, folderPath: revealPath.text }
          : null
      return {
        row: item.row,
        view: {
          ...item.view,
          botTreeDepth: row.depth,
          ...(index === 0 && divider ? { botDivider: true as const } : {}),
          ...(groupFacts ? { botGroupFacts: groupFacts } : {}),
          ...(botFacts ? { botFacts } : {}),
          ...(index === 0 && revealPath
            ? {
                botSidebarReveal: {
                  hostKey: pairedHostId,
                  folderIds: revealPath.ids
                }
              }
            : {})
        }
      }
    })
    units.push({
      key,
      kind: 'entry',
      depth: row.depth,
      parentKeys,
      drawn: row.entry.home,
      items
    })
  }
  const folders = new Map(folderState.folders.map((folder) => [folder.id, folder]))
  const folderRows = new Map(
    rows.flatMap((row) => (row.kind === 'folder' ? [[row.id, row] as const] : []))
  )
  for (let index = units.length - 1; index >= 0; index -= 1) {
    const unit = units[index]!
    if (unit.kind !== 'folder') {
      continue
    }
    const folderRow = folderRows.get(unit.key)
    const folder =
      folderRow?.folder ?? folders.get(unit.key.slice(botSidebarFolderRowId('').length))
    const stats = folderStats.get(folder?.id ?? '')
    const anchor =
      units.slice(index + 1).find((row) => row.parentKeys.includes(unit.key) && row.items[0])
        ?.items[0] ?? fallback
    if (!folder || !folderRow || !anchor) {
      continue
    }
    unit.items = [
      {
        row: anchor.row,
        view: {
          sectionListKey: `bot-folder:${pairedHostId}:${folder.id}`,
          botTreeDepth: unit.depth,
          botFolder: {
            folderId: folder.id,
            name: folder.name,
            hostKey: pairedHostId,
            foldKey: getBotSidebarFolderGroupKey(folder.id),
            expanded: folderRow.expanded,
            hasChildren: folderRow.hasChildren,
            memberCount: stats?.memberCount ?? 0,
            attentionCount: stats?.attentionCount ?? 0,
            workingCount: stats?.workingCount ?? 0,
            unreadCount: stats?.unreadCount ?? 0
          },
          ...(unit.depth === 0 && units.slice(0, index).some((row) => row.depth === 0)
            ? { botDivider: true as const }
            : {})
        }
      }
    ]
  }
  return units
}
