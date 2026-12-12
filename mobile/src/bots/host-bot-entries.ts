import type { Translate } from '../i18n/mobile-i18n'
import { getBotSidebarEntries } from '../../../src/shared/bots/bot-sidebar-entries'
import type { BotSidebarEntryActivity } from '../../../src/shared/bots/bot-sidebar-view'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../src/shared/execution-host/execution-host'
import { parseWorkspaceKey } from '../../../src/shared/workspace/identity/workspace-scope'
import { composeWorktreeHostIdentity } from '../../../src/shared/worktree/host-qualified-identity'
import type {
  Section,
  WorkspaceListItem,
  Worktree
} from '../worktree/workspace-list/workspace-list-types'
import { resolveWorktreeHostId } from '../worktree/row-presentation/worktree-host-context-labels'
import type { MobileLineageStores } from '../worktree/agent-lineage/mobile-workspace-lineage'
import { matchBotSearchText } from '../../../src/shared/bots/bot-sidebar-search'
import type { ListedHostBots, HostBotListing } from './host-bot-listing'
import {
  drawHostBotGroupEntry,
  hostAgentsByPaneKey,
  hostBotsById,
  listedHostBotGroups
} from './host-bot-group-row'
import type { lazyHostBotLineage } from './host-bot-worker-lines'
import type { BotChatFold } from '../../../src/shared/bots/bot-chat-tree'
import type { HostBotChatTrees } from './bot-chat-tree-reads'
import { drawHostBotEntry, hostBotActivityAt, type BotHostNames } from './host-bot-entry'

export type { BotHostNames } from './host-bot-entry'

export type HostBotSectionInputs = {
  /** Every live row on the host page, unfiltered, so a bot's lines show whatever the filters hide. */
  rows: readonly Worktree[]
  listings: readonly HostBotListing[]
  collapsedGroups: ReadonlySet<string>
  repoHostIdByRepoId: ReadonlyMap<string, ExecutionHostId>
  search: string
  /** The search shows paused bots the Bot options hide. */
  showPaused?: boolean
  /** The Paused section lists its bots; folded, it is its header alone. */
  pausedOpen?: boolean
  /** What this computer's bots are for, by id, read while searching; a bot also matches by it. */
  purposes?: ReadonlyMap<string, string>
  /** How the list draws a row, e.g. this phone's highlight. */
  drawRow: (row: Worktree) => WorkspaceListItem
  lineageStores?: MobileLineageStores
  /** The paired host's route id, which each host's chat folds are kept under (`hostBotsKey`). */
  pairedHostId: string
  /** Each unfolded bot's chats; a bot with none read lists its workspaces flat. */
  chatTrees: HostBotChatTrees
  /** This phone's chat folds and worker paging steps, by `botChatFoldKey`. */
  chatFolds: Readonly<Record<string, BotChatFold>>
  chatSteps: Readonly<Record<string, number>>
  t: Translate
}

/** One bot or group of one host, drawn, before the one list arranges them. */
export type DrawnBotEntry = {
  entry:
    | { kind: 'bot'; bot: { name: string; paused: boolean } }
    | { kind: 'group'; group: { name: string } }
  items: WorkspaceListItem[]
  preview?: NonNullable<Section['botPreview']>[number]
  activity: BotSidebarEntryActivity
  /** Its agents or any workspace it lists are working or asking now, so a capped list keeps it. */
  live: boolean
}

/** One host's bots and groups, drawn as rows, and every row identity they take from the projects. */
export function drawHostBotEntries(
  listing: ListedHostBots,
  hostRows: readonly Worktree[],
  inputs: HostBotSectionInputs,
  lineageOf: ReturnType<typeof lazyHostBotLineage>,
  hosts: BotHostNames
): { drawn: DrawnBotEntry[]; listed: Set<string>; total: number } {
  const shown = inputs.drawRow
  const { hostId } = listing
  const hostOf = (row: Worktree) => resolveWorktreeHostId(row, inputs.repoHostIdByRepoId)
  const identity = (row: Worktree) => composeWorktreeHostIdentity(hostOf(row), row.worktreeId)
  const folderHomes = hostRows.flatMap((row) => {
    const scope = parseWorkspaceKey(row.worktreeId)
    return row.workspaceKind === 'folder-workspace' && scope?.type === 'folder'
      ? [{ id: scope.folderWorkspaceId, executionHostId: hostId, row }]
      : []
  })
  const entries = getBotSidebarEntries(
    listing.bots.map((bot) => ({ ...bot, hostId })),
    listedHostBotGroups(listing.groups, hostId),
    folderHomes
  )
  const agentByPaneKey = hostAgentsByPaneKey(hostRows)
  const botsById = (listing.groups?.length ?? 0) > 0 ? hostBotsById(listing.bots) : listing.bots
  const query = inputs.search.trim().toLowerCase()
  const purposes = query && hostId === LOCAL_EXECUTION_HOST_ID ? inputs.purposes : undefined
  const listed = new Set<string>()
  const drawn: DrawnBotEntry[] = []
  const offline = listing.offline
  const host =
    hostId === LOCAL_EXECUTION_HOST_ID
      ? undefined
      : { id: hostId, label: listing.hostLabel, ...(offline ? { word: offline } : {}) }
  for (const entry of entries) {
    const { home } = entry
    listed.add(identity(home.row))
    if (entry.kind === 'group') {
      const { group, hostId: groupHostId } = entry.group
      if (!query || matchBotSearchText(group.name, inputs.search)) {
        drawn.push(
          drawHostBotGroupEntry({
            group,
            hostId: groupHostId,
            hostLabel: listing.hostLabel,
            offline,
            drawnHome: shown(home.row),
            sectionListKey: `bot-group:${identity(home.row)}`,
            bots: botsById,
            agentByPaneKey,
            homeRow: home.row,
            homeActivityAt: hostBotActivityAt([home.row])
          })
        )
      }
      continue
    }
    const botEntry = drawHostBotEntry({
      entry,
      listing,
      inputs,
      query,
      purposes,
      host,
      hosts,
      hostOf,
      identity,
      lineageOf,
      listed
    })
    if (botEntry) {
      drawn.push(botEntry)
    }
  }
  return { drawn, listed, total: entries.length }
}
