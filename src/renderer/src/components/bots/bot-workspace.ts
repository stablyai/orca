// An agent's page is its home folder workspace; these resolve the agent behind a workspace or tab.
import { readBots, readBotsEnabled, useBots, useBotsEnabled } from '@/lib/bot-catalog'
import { useBotGroups } from '@/lib/bot-group-list'
import type { Bot } from '../../../../shared/bot-types'
import type { BotGroup } from '../../../../shared/bots/bot-group'
import type { Tab } from '../../../../shared/workspace-layout/tab-groups/tab-types'
import { physicalWorkspaceOf } from '../../../../shared/workspace/identity/person-workspace-key'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { botOfHomeWorkspace } from '../../../../shared/bots/bot-homes'
import { isBotHomeTab } from '../../../../shared/bots/bot-home-tab'
import {
  resolveWorkspaceAgent,
  workspaceMayHaveAgent,
  type WorkspaceAgentContext
} from '../../../../shared/bots/workspace-agent-resolution'

/** With `hostId`, only an agent on that host, so the same workspace id on two hosts never names the other's. */
export function findBotByWorkspace(
  bots: readonly Bot[],
  workspaceId: string | null,
  hostId?: ExecutionHostId
): Bot | null {
  return resolveWorkspaceAgent(bots, workspaceId, hostId)?.agent ?? null
}

/** With bots off a home is a plain folder. */
export function isBotPage(workspaceId: string): boolean {
  return readBotsEnabled() && findBotByWorkspace(readBots(), workspaceId) !== null
}

/** Subscribes to the agent catalog only when `workspaceId` can belong to an agent. */
export function useWorkspaceAgents(workspaceId: string | null): readonly Bot[] {
  const enabled = useBotsEnabled()
  return useBots(enabled && workspaceMayHaveAgent(workspaceId))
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

/** The group whose room lives in this folder workspace; like a bot's home, only with bots on. */
export function useBotGroupForWorkspace(workspaceId: string | null): BotGroup | null {
  const botsEnabled = useBotsEnabled()
  const physical = workspaceId ? physicalWorkspaceOf(workspaceId) : null
  const groups = useBotGroups(botsEnabled && workspaceMayHaveAgent(workspaceId))
  return botOfHomeWorkspace(groups, physical)
}

/** The bot's Chat, shown as its Home tab, which stays open for the life of the bot. */
export function isBotChatSession(bots: readonly Bot[], sessionId: string): boolean {
  return bots.some((bot) => bot.chatSessionId === sessionId)
}

/** Whether `tab` is the Home of the workspace that holds it; with agents off there is no Home. */
export function isBotChatTab(
  tab: Pick<Tab, 'contentType' | 'entityId' | 'worktreeId'> & Partial<Pick<Tab, 'executionHostId'>>
): boolean {
  return (
    readBotsEnabled() &&
    isBotHomeTab(tab, findBotByWorkspace(readBots(), tab.worktreeId, tab.executionHostId))
  )
}
