import type { BotGroup } from '../../../src/shared/bots/bot-group'
import { botPreviewFacts, botPreviewSignal } from '../../../src/shared/bots/bot-collapsed-preview'
import { botGroupStatusOf } from '../../../src/shared/bots/bot-group-status'
import { botGroupMemberBots } from '../../../src/shared/bots/bot-sidebar-entries'
import {
  botGroupMemberEntryKeys,
  botSidebarEntryKey
} from '../../../src/shared/bots/bot-sidebar-entry-key'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../src/shared/execution-host/execution-host'
import { getWorktreeDotStatus } from '../worktree/workspace-list/workspace-list-ordering'
import type { WorkspaceListItem, Worktree } from '../worktree/workspace-list/workspace-list-types'
import { mobileBotAvatarSource } from './host-bot-row-facts'
import type { ListedBot } from './host-bots-operations'
import type { DrawnBotEntry } from './host-bot-drawn-entry'
import { countBotGroupItemsNeedingYou } from './bot-group-fold-rows'

type AgentRow = NonNullable<Worktree['agents']>[number]

/** Every agent row on one host's page by pane key, where a group's member sessions are found. */
export function hostAgentsByPaneKey(rows: readonly Worktree[]): ReadonlyMap<string, AgentRow> {
  return new Map(
    rows.flatMap((row) => (row.agents ?? []).map((agent) => [agent.paneKey, agent] as const))
  )
}

/** Wraps each group with the execution host that listed it so `getBotHomes` matches its folder home. */
export function listedHostBotGroups(
  groups: readonly BotGroup[] | undefined,
  hostId: ExecutionHostId
) {
  return (groups ?? []).map((group) => ({
    group,
    id: group.id,
    hostId,
    folderWorkspaceId: group.folderWorkspaceId,
    sidebarOrder: group.sidebarOrder,
    createdAt: group.createdAt
  }))
}

/** O(1) lookup table for a listing's bots when building multiple group rows. */
export function hostBotsById(bots: readonly ListedBot[]): ReadonlyMap<string, ListedBot> {
  return new Map(bots.map((bot) => [bot.id, bot]))
}

/** Draws a group sidebar entry with its live and activity metadata for the Bots section. */
export function drawHostBotGroupEntry(
  input: Parameters<typeof hostBotGroupRow>[0] & {
    homeRow: Worktree
    homeActivityAt: number
    needsYou?: Readonly<Record<string, number>>
  }
): DrawnBotEntry {
  const { group, hostId, offline } = input
  const groupRow = hostBotGroupRow({
    ...input,
    itemsNeedingYou: offline ? undefined : countBotGroupItemsNeedingYou(group, input.needsYou)
  })
  const dot = groupRow.view.botGroupFacts?.dot
  return {
    key: botSidebarEntryKey({ hostId, id: group.id }),
    entry: { kind: 'group', group, memberKeys: botGroupMemberEntryKeys({ ...group, hostId }) },
    items: [groupRow],
    live: !input.offline && (dot === 'working' || dot === 'permission'),
    activity: {
      asleep: Boolean(input.offline),
      // Its home, its room's members and its home's unread. The desktop also counts the home's
      // worker workspaces, which a phone's group entry doesn't list.
      signal: input.offline
        ? null
        : botPreviewSignal(
            botPreviewFacts({
              own: getWorktreeDotStatus(input.homeRow),
              workspaces: dot ? [dot] : [],
              homeUnread: input.homeRow.unread,
              paused: false
            })
          ),
      activityAt: Math.max(input.homeActivityAt, input.group.latest?.at ?? 0)
    }
  }
}

/** A group's row in the Bots list, drawn over its hidden home's row as the desktop draws the room. */
export function hostBotGroupRow(input: {
  group: BotGroup
  /** The host the room runs on, named on its row when it is a server rather than the paired computer. */
  hostId: ExecutionHostId
  hostLabel: string
  /** The server's down word while offline; dims the row and hides live status. */
  offline?: string
  itemsNeedingYou?: number
  drawnHome: WorkspaceListItem
  sectionListKey: string
  bots: readonly ListedBot[] | ReadonlyMap<string, ListedBot>
  agentByPaneKey: ReadonlyMap<string, AgentRow>
}): WorkspaceListItem {
  const { group, drawnHome } = input
  return {
    row: { ...drawnHome.row, displayName: group.name },
    view: {
      ...drawnHome.view,
      sectionListKey: input.sectionListKey,
      lineageDepth: 0,
      projectGroupDepth: 0,
      inFolderScanGroup: false,
      ...(input.offline ? { dimmed: true as const } : {}),
      botGroupFacts: {
        group,
        itemsNeedingYou: input.itemsNeedingYou,
        members: botGroupMemberBots(group, input.bots).map((bot) => ({
          id: bot.id,
          name: bot.name,
          avatar: mobileBotAvatarSource(bot)
        })),
        dot: input.offline
          ? null
          : botGroupStatusOf(group, (paneKey) => input.agentByPaneKey.get(paneKey)),
        ...(input.hostId === LOCAL_EXECUTION_HOST_ID
          ? {}
          : {
              host: {
                id: input.hostId,
                label: input.hostLabel,
                ...(input.offline ? { word: input.offline } : {})
              }
            })
      }
    }
  }
}
