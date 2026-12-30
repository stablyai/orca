import { readBotConversationActsForMany } from './access/bot-conversation-acts-for'
import { botTurnAudienceOf } from './turns/bot-turn-audience'
import type { BotConversationActsFor } from '../runtime/orchestration/db/bot-requests/bot-conversation-acts-for-store'
import type { Bot } from '#shared/bot-types'
import type { BotChatWorkspaceLink } from '#shared/bots/chat-tree/bot-chat-tree'
import type { BotChatHostChat, BotChatHostTree } from '#shared/bots/chat-tree/bot-chat-tree-homes'
import { isBotGroupMemberSession } from '#shared/bots/groups/bot-group'
import { getRepoIdFromWorktreeId } from '#shared/worktree/id'
import { isWorktreeRetiredByRemoval } from '#shared/worktree/removal/removal-visibility'
import type { Worktree } from '#shared/worktree/types'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'

export function isProjectChat(chat: BotChatHostChat, record?: BotConversationActsFor): boolean {
  return (
    !!chat.chatId &&
    !chat.closed &&
    !chat.run &&
    botTurnAudienceOf(record?.actsFor).kind !== 'teammates' &&
    (!chat.whoseHome || chat.whoseHome === 'owner') &&
    !isBotGroupMemberSession(chat.chatId)
  )
}

export function linkableProjectRoot(row: Worktree): boolean {
  return (
    !!row.instanceId &&
    !row.isArchived &&
    !row.isMainWorktree &&
    (!row.botOwner || row.botOwner.released === true) &&
    !isWorktreeRetiredByRemoval(row)
  )
}

export async function saveChatWorkspaceLink(
  runtime: OrcaRuntimeService,
  botId: string,
  link: BotChatWorkspaceLink
): Promise<boolean> {
  return runtime.parts.orchestration.saveBotChatWorkspaceLink({
    botId,
    workspaceId: link.workspaceId,
    instanceId: link.instanceId,
    chatId: link.chatId
  })
}

export async function removeChatWorkspaceLink(
  runtime: OrcaRuntimeService,
  botId: string,
  workspaceId: string,
  chatId: string
): Promise<boolean> {
  return runtime.parts.orchestration.removeBotChatWorkspaceLink({ botId, workspaceId, chatId })
}

export async function withChatWorkspaceLinks(
  runtime: OrcaRuntimeService,
  bot: Bot,
  tree: BotChatHostTree
): Promise<BotChatHostTree> {
  const assignments = await runtime.parts.orchestration.readBotChatWorkspaceLinks(bot.id)
  runtime.parts.bots.watchBotWorkspaceLinks?.(bot.id, assignments)
  if (!assignments.length) {
    return tree
  }
  const stamps = readBotConversationActsForMany(
    runtime,
    assignments.map((link) => link.chatId)
  )
  const chats = new Set(
    tree.chats
      .filter((chat) => isProjectChat(chat, stamps.get(chat.chatId)))
      .map((chat) => chat.chatId)
  )
  const projects = new Map<string, BotChatWorkspaceLink[]>()
  for (const link of assignments) {
    if (!chats.has(link.chatId)) {
      continue
    }
    const repoId = getRepoIdFromWorktreeId(link.workspaceId)
    const project = projects.get(repoId) ?? []
    project.push(link)
    projects.set(repoId, project)
  }
  const workspaceLinks: BotChatWorkspaceLink[] = []
  for (const [repoId, assignments] of projects) {
    const roots = await runtime.parts.catalog
      .listLocalProjectWorktrees(repoId)
      .catch((error: unknown) => {
        console.error('[bots] Failed to read a linked workspace project:', error)
        return []
      })
    const instances = new Map(
      roots.filter(linkableProjectRoot).map((row) => [row.id, row.instanceId])
    )
    workspaceLinks.push(
      ...assignments.filter((link) => instances.get(link.workspaceId) === link.instanceId)
    )
  }
  return workspaceLinks.length ? { ...tree, workspaceLinks } : tree
}
