import type { BotGroup } from '../../../src/shared/bots/groups/bot-group'
import {
  botPreviewFacts,
  botPreviewSignal
} from '../../../src/shared/bots/sidebar/bot-collapsed-preview'
import { botGroupStatusOf } from '../../../src/shared/bots/groups/bot-group-status'
import type { BotSidebarEntryActivity } from '../../../src/shared/bots/sidebar/bot-sidebar-view'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../src/shared/execution-host/execution-host'
import { getWorktreeDotStatus } from '../worktree/workspace-list/workspace-list-ordering'
import type { WorkspaceListItem, Worktree } from '../worktree/workspace-list/workspace-list-types'
import { mobileBotGroupFaces } from './host-bot-row-facts'
import type { ListedBot } from './core/host-bots-operations'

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

/** Draws a group sidebar entry with its live and activity metadata for the Bots section. */
export function drawHostBotGroupEntry(
  input: Parameters<typeof hostBotGroupRow>[0] & {
    homeRow: Worktree
    homeActivityAt: number
  }
): {
  entry: { kind: 'group'; group: BotGroup }
  items: WorkspaceListItem[]
  live: boolean
  activity: BotSidebarEntryActivity
} {
  const groupRow = hostBotGroupRow(input)
  const dot = groupRow.view.botGroupFacts?.dot
  return {
    entry: { kind: 'group', group: input.group },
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
  hostKey?: string
  hostLabel: string
  /** The server's down word while offline; dims the row and hides live status. */
  offline?: string
  drawnHome: WorkspaceListItem
  sectionListKey: string
  bots: readonly ListedBot[]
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
        hostKey: input.hostKey,
        members: mobileBotGroupFaces(group, input.bots, input.hostKey),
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
