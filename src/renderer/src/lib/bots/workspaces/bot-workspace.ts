// An agent's page is its home folder workspace; these resolve the agent behind a workspace or tab.
import { readBots, readBotsEnabled, useBots, useBotsEnabled } from '@/lib/bot-catalog'
import { useShallow } from '@/store/shallow'
import { groupedBy } from '../../../../../shared/collections/grouped-by'
import { useAppStoreFieldsWhen } from '@/store/use-app-store-keys'
import {
  hostlessChatsAreLocal,
  recordedWorkspaceOwner,
  workspaceIsProvenLocal
} from '@/lib/workspace/ownership/recorded-workspace-owner'
import { getSelectedFolderTwinHostId } from '@/lib/workspace/ownership/folder-workspace-runtime-owner'
import { selectFocusedChatTab } from '@/lib/focused-chat-workers'
import {
  workspaceOwnerKeys,
  type WorktreeRuntimeOwnerState
} from '@/lib/workspace/ownership/worktree-runtime-owner-state'
import { useBotGroups } from '@/lib/bot-group-list'
import type { Bot } from '../../../../../shared/bot-types'
import type { BotGroup } from '../../../../../shared/bots/groups/bot-group'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import { parseWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { physicalWorkspaceOf } from '../../../../../shared/workspace/identity/person-workspace-key'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { botOfHomeWorkspace } from '../../../../../shared/bots/workspaces/bot-homes'
import { getRuntimeTargetHostId } from '@/runtime/rpc/targets/runtime-client-target'
import type { NativeChatVisualOwner } from '@/lib/agent-session/tab-identity/native-chat-visual-owner'
import {
  isBotHomeTab,
  type HostlessChatsAreLocal
} from '../../../../../shared/bots/chats/bot-home-tab'
import {
  resolveWorkspaceAgent,
  workspaceMayHaveAgent,
  type WorkspaceAgentContext
} from '../../../../../shared/bots/work/workspace-agent-resolution'

/** With `hostId`, only an agent on that host, so the same workspace id on two hosts never names the other's. */
export function findBotByWorkspace(
  bots: readonly Bot[],
  workspaceId: string | null,
  hostId?: ExecutionHostId
): Bot | null {
  return resolveWorkspaceAgent(bots, workspaceId, hostId)?.agent ?? null
}

/**
 * The bot a chat tab belongs to: the one on the tab's own host. A tab saved without a host is the
 * local bot's only once `hostlessAreLocal` proves this app owns the workspace, and never another host's.
 * A teammate's workspace is never this app's own, so its tabs resolve through the view as they are.
 */
export function findBotForChatTab(
  bots: readonly Bot[],
  workspaceId: string | null,
  tabHostId: ExecutionHostId | undefined,
  hostlessAreLocal: HostlessChatsAreLocal
): Bot | null {
  if (tabHostId) {
    return findBotByWorkspace(bots, workspaceId, tabHostId)
  }
  const viewed = resolveWorkspaceAgent(bots, workspaceId)
  if (viewed && !viewed.isOwnWorkspace) {
    return viewed.agent
  }
  const local = findBotByWorkspace(bots, workspaceId, LOCAL_EXECUTION_HOST_ID)
  return local && hostlessAreLocal() ? local : null
}

/** With bots off a home is a plain folder. */
export function isBotPage(workspaceId: string): boolean {
  return readBotsEnabled() && findBotByWorkspace(readBots(), workspaceId) !== null
}

const NO_BOTS: readonly Bot[] = []
const homeBots = new WeakMap<readonly Bot[], Map<string, Bot[]>>()

function botsForHome(roster: readonly Bot[], folderId: string): readonly Bot[] {
  let byFolder = homeBots.get(roster)
  if (!byFolder) {
    byFolder = groupedBy(roster, (bot) => bot.folderWorkspaceId)
    homeBots.set(roster, byFolder)
  }
  return byFolder.get(folderId) ?? NO_BOTS
}

/** Keep all hosts in roster order. Each tab resolves its own host, including saved hostless tabs. */
export function useBotsForHome(folderId: string | null): readonly Bot[] {
  const select = useShallow((roster: readonly Bot[]) =>
    folderId === null ? NO_BOTS : botsForHome(roster, folderId)
  )
  return useBots(folderId !== null, 'roster', select)
}

/** Subscribes to the agent catalog only when `workspaceId` can belong to an agent. */
export function useWorkspaceAgents(workspaceId: string | null): readonly Bot[] {
  const enabled = useBotsEnabled()
  const scope = enabled && workspaceId ? parseWorkspaceKey(physicalWorkspaceOf(workspaceId)) : null
  return useBotsForHome(scope?.type === 'folder' ? scope.folderWorkspaceId : null)
}

/** Full resolved agent context for `workspaceId` (including whether it is the viewer's own workspace). */
export function useWorkspaceAgent(
  workspaceId: string | null,
  hostId?: ExecutionHostId
): WorkspaceAgentContext | null {
  return resolveWorkspaceAgent(useWorkspaceAgents(workspaceId), workspaceId, hostId)
}

/** Only folder workspaces (and teammate views of them) can be an agent's home; other workspaces skip catalog reads. */
export function useBotForWorkspace(
  workspaceId: string | null,
  hostId?: ExecutionHostId
): Bot | null {
  return useWorkspaceAgent(workspaceId, hostId)?.agent ?? null
}

/** A chat's home workspace and the host it runs on. */
export type BotChatHome = Pick<NativeChatVisualOwner, 'worktreeId' | 'target'>

/** The bot on the chat's own host, since another host's bot can share its home id; outside a chat,
 *  `workspaceId`'s on any host. */
export function findBotForChat(
  bots: readonly Bot[],
  owner: BotChatHome | null,
  workspaceId: string | null = null
): Bot | null {
  return owner
    ? findBotByWorkspace(bots, owner.worktreeId, getRuntimeTargetHostId(owner.target))
    : findBotByWorkspace(bots, workspaceId)
}

export function useBotForChat(
  owner: BotChatHome | null,
  workspaceId: string | null = null
): Bot | null {
  return findBotForChat(useWorkspaceAgents(owner?.worktreeId ?? workspaceId), owner, workspaceId)
}

/** Whether this app's records own `workspaceId`, asked only where a local bot could claim a hostless chat. */
export function useHostlessChatsAreLocal(
  bots: readonly Bot[],
  workspaceId: string | null
): boolean {
  const local =
    workspaceId !== null && findBotByWorkspace(bots, workspaceId, LOCAL_EXECUTION_HOST_ID) !== null
  return useAppStoreFieldsWhen(
    local,
    workspaceOwnerKeys,
    (state) => workspaceId !== null && workspaceIsProvenLocal(state, workspaceId),
    false
  )
}

export function useBotForChatTab(
  workspaceId: string | null,
  tabHostId: ExecutionHostId | undefined
): Bot | null {
  const bots = useWorkspaceAgents(workspaceId)
  const hostlessLocal = useHostlessChatsAreLocal(tabHostId ? NO_BOTS : bots, workspaceId)
  return findBotForChatTab(bots, workspaceId, tabHostId, () => hostlessLocal)
}

/** The paused bot in front: the focused chat's, else the selected copy's; null when two copies could be meant. */
export function usePausedBotInFront(workspaceId: string | null): Bot | null {
  const bots = useWorkspaceAgents(workspaceId)
  const bot = useAppStoreFieldsWhen(
    workspaceId !== null && bots.some((entry) => entry.paused),
    [...workspaceOwnerKeys, 'activeGroupIdByWorktree', 'groupsByWorktree', 'unifiedTabsByWorktree'],
    (state) => {
      const tab = selectFocusedChatTab(state, workspaceId)
      if (tab) {
        const hostlessLocal = hostlessChatsAreLocal(state, tab.worktreeId)
        const known = findBotForChatTab(bots, workspaceId, tab.executionHostId, hostlessLocal)
        // A chat saved without its computer: the one computer recorded for its folder owns it.
        const owner =
          known || tab.executionHostId ? null : recordedWorkspaceOwner(state, tab.worktreeId)
        const restored = state.restoredRuntimeHostIdByWorkspaceSessionKey?.[tab.worktreeId]
        return owner && (!restored || restored === owner)
          ? findBotByWorkspace(bots, workspaceId, owner)
          : known
      }
      const hostId = getSelectedFolderTwinHostId(state, workspaceId)
      return hostId || bots.length === 1 ? findBotByWorkspace(bots, workspaceId, hostId) : null
    },
    null
  )
  return bot?.paused ? bot : null
}

/** The group whose room lives in this folder workspace; like a bot's home, only with bots on. */
export function useBotGroupForWorkspace(workspaceId: string | null): BotGroup | null {
  const botsEnabled = useBotsEnabled()
  const physical = workspaceId ? physicalWorkspaceOf(workspaceId) : null
  const groups = useBotGroups(botsEnabled && workspaceMayHaveAgent(workspaceId))
  return botOfHomeWorkspace(groups, physical)
}

/** Whether `tab` is the locked Home of the workspace that holds it, as its row shows it; with agents off there is no Home. */
export function isBotChatTab(
  tab: Pick<Tab, 'contentType' | 'entityId' | 'worktreeId' | 'executionHostId'>,
  ownerState: WorktreeRuntimeOwnerState
): boolean {
  return (
    readBotsEnabled() &&
    isBotHomeTab(
      tab,
      findBotForChatTab(
        readBots(),
        tab.worktreeId,
        tab.executionHostId,
        hostlessChatsAreLocal(ownerState, tab.worktreeId)
      )
    )
  )
}
