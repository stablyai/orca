import type { Bot } from '#shared/bot-types'
import { botOwnChatTree, type BotChatTreeRead } from '#shared/bots/chat-tree/bot-chat-tree'
import { botHostKey } from '#shared/bots/hosts/bot-host-key'
import { isBotHome } from '#shared/bots/workspaces/bot-homes'
import {
  findProjectBotForHeader,
  findProjectIdForRepo,
  projectBotHostKey,
  selectProjectBotSidebarSubChats
} from '#shared/bots/workspaces/project-bot'
import type { FolderWorkspace } from '#shared/folder-workspaces/folder-workspace-types'
import type { Project, ProjectHostSetup } from '#shared/project/project-types'
import type { HostSectionRow } from '#shared/sidebar-list/hosts/host-section-rows'
import type { WorktreeGroupBy } from '#shared/sidebar-list/row-types'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import type { RenderRow } from './render-row'

/** Attaches each Project Bot to its Project header row, surfaces active/recent non-Home sub-chats under expanded headers, and reports represented bots. */
export function attachProjectBotsToHeaders(args: {
  rows: readonly HostSectionRow[]
  groupBy: WorktreeGroupBy
  collapsedGroups?: ReadonlySet<string>
  projects: readonly Pick<Project, 'id' | 'sourceRepoIds' | 'members'>[]
  projectHostSetups: readonly Pick<ProjectHostSetup, 'projectId' | 'repoId'>[]
  projectBots: readonly Bot[]
  botHomes: readonly FolderWorkspace[]
  chatTreesByBotKey?: ReadonlyMap<string, BotChatTreeRead>
  failedBotKeys?: ReadonlySet<string>
  activeHomeKey?: string | null
  activeFrontChatId?: string | null
  now?: number
}): { rows: RenderRow[]; representedBotKeys: ReadonlySet<string>; expandedBots: Bot[] } {
  const {
    rows,
    groupBy,
    collapsedGroups,
    projects,
    projectHostSetups,
    projectBots,
    botHomes,
    chatTreesByBotKey,
    failedBotKeys,
    activeHomeKey,
    activeFrontChatId,
    now = Date.now()
  } = args
  const representedBotKeys = new Set<string>()
  const expandedBots: Bot[] = []
  if (groupBy !== 'repo' || projectBots.length === 0 || botHomes.length === 0) {
    return { rows: [...rows], representedBotKeys, expandedBots }
  }
  const result: RenderRow[] = []
  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index]!
    if (row.type !== 'header' || !row.repo || row.repeated) {
      result.push(row)
      continue
    }
    const projectId = findProjectIdForRepo(row.repo, projects, projectHostSetups)
    if (!projectId) {
      result.push(row)
      continue
    }
    const bot = findProjectBotForHeader({
      bots: projectBots,
      projectId,
      repo: row.repo,
      headerHostId: row.hostId,
      excludeKeys: representedBotKeys
    })
    if (!bot) {
      result.push(row)
      continue
    }
    const home = botHomes.find((workspace) => isBotHome(workspace, bot))
    if (!home) {
      result.push(row)
      continue
    }
    // Count representation even while the Project header is collapsed so collapsing doesn't move the bot to upper Bots.
    representedBotKeys.add(projectBotHostKey(bot))
    const collapseKey = row.collapseKey ?? row.key
    const isCollapsed = collapsedGroups?.has(collapseKey) ?? false
    if (!isCollapsed) {
      expandedBots.push(bot)
    }
    const botKey = botHostKey(bot.hostId, bot.id)
    const tree = !isCollapsed ? chatTreesByBotKey?.get(botKey) : undefined
    const readFailed = !isCollapsed && (failedBotKeys?.has(botKey) ?? false)
    const ownChats = tree ? botOwnChatTree(tree).chats : []
    const homeKey = folderWorkspaceKey(home.id)
    const isBotHomeFront = Boolean(activeHomeKey && activeHomeKey === homeKey)
    const frontChatId = isBotHomeFront ? (activeFrontChatId ?? null) : null
    const subChats =
      !isCollapsed && ownChats.length > 0
        ? selectProjectBotSidebarSubChats(ownChats, { now, activeChatId: frontChatId })
        : []
    const subChatActive = Boolean(
      frontChatId &&
      subChats.some((chat) => chat.chatId === frontChatId || chat.liveSessionId === frontChatId)
    )
    result.push({
      ...row,
      projectBot: { projectId, bot, home, ...(subChatActive ? { subChatActive: true } : {}) }
    })
    const groupDepth = (row.projectGroupDepth ?? 0) + (row.projectGroup ? 1 : 0)
    for (const chat of subChats) {
      const isActive = Boolean(
        frontChatId && (chat.chatId === frontChatId || chat.liveSessionId === frontChatId)
      )
      result.push({
        type: 'project-bot-chat',
        key: `project-bot-chat:${bot.hostId}:${bot.id}:${chat.chatId}`,
        projectId,
        bot,
        home,
        chat,
        groupDepth,
        isActive
      })
    }
    if (readFailed) {
      result.push({
        type: 'project-bot-read-error',
        key: `project-bot-read-error:${bot.hostId}:${bot.id}`,
        projectId,
        bot,
        groupDepth
      })
    }
  }
  return { rows: result, representedBotKeys, expandedBots }
}
