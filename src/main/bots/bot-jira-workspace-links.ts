import { botHomeFolder, localBotHomeFilesystem } from './bot-home'
import { join } from 'node:path'
import { getJiraSiteIdentity, parseJiraIssueUrl } from '../../shared/jira/jira-issue-url'
import type { Bot } from '../../shared/bot-types'
import type { BotChatWorkspaceLink } from '../../shared/bots/bot-chat-tree'
import type { BotChatHostChat, BotChatHostTree } from '../../shared/bots/bot-chat-tree-model'
import type { RuntimeWorktreeRecord } from '../../shared/worktree/catalog/runtime-worktree-contracts'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import { isWorktreeRetiredByRemoval } from '../../shared/worktree/removal/removal-visibility'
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
    return tree
  }
  try {
    const config = configSchema.parse(JSON.parse(raw))
    const site = getJiraSiteIdentity(config.jiraSiteUrl)
    if (!site) {
      return tree
    }
    const { worktrees } = await runtime.listManagedWorktrees(
      `id:${config.repoId}`,
      Number.MAX_SAFE_INTEGER
    )
    const links = linkJiraWorkspaces(tree.chats, worktrees, site)
    return links.length ? { ...tree, workspaceLinks: links } : tree
  } catch (error) {
    console.error('[bots] failed to read Jira workspace links:', error)
    return tree
  }
}

export function linkJiraWorkspaces(
  chats: readonly BotChatHostChat[],
  worktrees: readonly RuntimeWorktreeRecord[],
  site: { origin: string; sitePath: string }
): BotChatWorkspaceLink[] {
  const chatsByIssue = new Map<string, BotChatHostChat | null>()
  for (const chat of chats) {
    const issue = chat.title.match(/^([A-Z][A-Z0-9_]*-\d+): /)?.[1]
    if (issue && chat.origin === 'side' && !chat.whoseHome && !chat.closed) {
      chatsByIssue.set(issue, chatsByIssue.has(issue) ? null : chat)
    }
  }
  const rootsByIssue = new Map<string, RuntimeWorktreeRecord | null>()
  for (const worktree of worktrees) {
    if (
      !worktree.instanceId ||
      worktree.hostId !== LOCAL_EXECUTION_HOST_ID ||
      worktree.isArchived ||
      worktree.isMainWorktree ||
      (worktree.botOwner && !worktree.botOwner.released) ||
      worktree.parentWorktreeId ||
      worktree.workspaceLineage ||
      worktree.crossStoreLineage ||
      isWorktreeRetiredByRemoval(worktree)
    ) {
      continue
    }
    const issues = new Set(
      (worktree.linkedItems ?? []).flatMap((item) => {
        const url =
          item.provider === 'jira' && item.type === 'issue' && item.url
            ? parseJiraIssueUrl(item.url)
            : null
        return url?.origin === site.origin && url.sitePath === site.sitePath ? [url.issueKey] : []
      })
    )
    for (const issue of issues) {
      rootsByIssue.set(issue, issues.size > 1 || rootsByIssue.has(issue) ? null : worktree)
    }
  }
  return [...chatsByIssue].flatMap(([issue, chat]) => {
    const root = rootsByIssue.get(issue)
    return chat && root?.instanceId ? [{ chatId: chat.chatId, instanceId: root.instanceId }] : []
  })
}
