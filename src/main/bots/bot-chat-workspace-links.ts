import { readBotConversationActsForMany } from './access/bot-conversation-acts-for'
import { botTurnAudienceOf } from './turns/bot-turn-audience'
import type { BotConversationActsFor } from '../runtime/orchestration/db/bot-requests/bot-conversation-acts-for-store'
import type { Bot } from '../../shared/bot-types'
import type { BotChatWorkspaceLink } from '../../shared/bots/chat-tree/bot-chat-tree'
import type { BotChatHostChat, BotChatHostTree } from '../../shared/bots/chat-tree/bot-chat-tree-homes'
import { isBotGroupMemberSession } from '../../shared/bots/groups/bot-group'
import { getRepoIdFromWorktreeId } from '../../shared/worktree/id'
import { isWorktreeRetiredByRemoval } from '../../shared/worktree/removal/removal-visibility'
import type { Worktree } from '../../shared/worktree/types'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'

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

export function saveChatWorkspaceLink(
  db: OrchestrationDb,
  botId: string,
  link: BotChatWorkspaceLink
): boolean {
  const result = db.db
    .prepare(`INSERT INTO bot_chat_workspaces (bot_id, workspace_id, instance_id, chat_id) VALUES (?, ?, ?, ?)
      ON CONFLICT(bot_id, workspace_id) DO UPDATE SET instance_id = excluded.instance_id, chat_id = excluded.chat_id
      WHERE instance_id <> excluded.instance_id OR chat_id <> excluded.chat_id`)
    .run(botId, link.workspaceId, link.instanceId, link.chatId)
  return result.changes > 0
}

export function removeChatWorkspaceLink(
  db: OrchestrationDb,
  botId: string,
  workspaceId: string,
  chatId: string
): boolean {
  return (
    db.db
      .prepare(
        'DELETE FROM bot_chat_workspaces WHERE bot_id = ? AND workspace_id = ? AND chat_id = ?'
      )
      .run(botId, workspaceId, chatId).changes > 0
  )
}

export async function withChatWorkspaceLinks(
  runtime: OrcaRuntimeService,
  bot: Bot,
  tree: BotChatHostTree
): Promise<BotChatHostTree> {
  const rows = runtime
    .getOrchestrationDb()
    .db.prepare(
      'SELECT workspace_id, instance_id, chat_id FROM bot_chat_workspaces WHERE bot_id = ? ORDER BY workspace_id'
    )
    .all(bot.id)
  const assignments = rows.map((row) => ({
    chatId: String(row.chat_id),
    workspaceId: String(row.workspace_id),
    instanceId: String(row.instance_id)
  }))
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
    const roots = await runtime.parts.catalog.listLocalProjectWorktrees(repoId).catch((error: unknown) => {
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
