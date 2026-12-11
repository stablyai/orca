import { botHomeFolder, localBotHomeFilesystem } from './bot-home'
import { join } from 'node:path'
import { getJiraSiteIdentity } from '../../shared/jira/jira-issue-url'
import type { Bot } from '../../shared/bot-types'
import type { BotChatWorkspaceLink } from '../../shared/bots/bot-chat-tree'
import type { BotChatHostChat, BotChatHostTree } from '../../shared/bots/bot-chat-tree-model'
import type { RuntimeWorktreeRecord } from '../../shared/worktree/catalog/runtime-worktree-contracts'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import { jiraWorkspaceRoots, ticketChatIssue } from '../../shared/bots/bot-jira-workspace-roots'
import { isBotGroupMemberSession } from '../../shared/bots/bot-group'
import type { Worktree } from '../../shared/worktree/types'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import * as z from 'zod'

const configSchema = lazyZodSchema(() =>
  z.object({ repoId: z.string().min(1), jiraSiteUrl: z.url() })
)

export async function withBotJiraWorkspaceLinks(
  runtime: OrcaRuntimeService,
  bot: Bot,
  tree: BotChatHostTree
): Promise<BotChatHostTree> {
  const raw = await localBotHomeFilesystem.readText(
    join(botHomeFolder(bot), 'jira-workspaces.json')
  )
  if (!raw) {
    runtime.botJiraProjects.delete(bot.id)
    return tree
  }
  let config
  try {
    config = configSchema.parse(JSON.parse(raw))
  } catch {
    runtime.botJiraProjects.delete(bot.id)
    return tree
  }
  try {
    const site = getJiraSiteIdentity(config.jiraSiteUrl)
    if (!site) {
      runtime.botJiraProjects.delete(bot.id)
      return tree
    }
    runtime.botJiraProjects.set(bot.id, config.repoId)
    const worktrees = await runtime.listLocalProjectWorktrees(config.repoId)
    const links = linkJiraWorkspaces(tree.chats, worktrees, site)
    return links.length
      ? { ...tree, workspaceLinks: links, workspaceLinkScope: { repoId: config.repoId, ...site } }
      : tree
  } catch (error) {
    console.error('[bots] failed to read Jira workspace links:', error)
    return tree
  }
}

export function linkJiraWorkspaces(
  chats: readonly BotChatHostChat[],
  worktrees: readonly (Worktree &
    Partial<
      Pick<RuntimeWorktreeRecord, 'workspaceLineage' | 'parentWorktreeId' | 'crossStoreLineage'>
    >)[],
  site: { origin: string; sitePath: string }
): BotChatWorkspaceLink[] {
  const chatsByIssue = new Map<string, BotChatHostChat | null>()
  for (const chat of chats) {
    const issue = ticketChatIssue(chat.title)
    if (
      issue &&
      chat.origin === 'side' &&
      !chat.whoseHome &&
      !chat.closed &&
      !isBotGroupMemberSession(chat.chatId)
    ) {
      chatsByIssue.set(issue, chatsByIssue.has(issue) ? null : chat)
    }
  }
  const rootsByIssue = jiraWorkspaceRoots(
    worktrees.filter(
      (row) =>
        row.hostId === LOCAL_EXECUTION_HOST_ID &&
        !row.parentWorktreeId &&
        !row.workspaceLineage &&
        !row.crossStoreLineage
    ),
    site
  )
  return [...chatsByIssue].flatMap(([issue, chat]) => {
    const instanceId = rootsByIssue.get(issue)
    return chat && instanceId ? [{ chatId: chat.chatId, instanceId }] : []
  })
}
