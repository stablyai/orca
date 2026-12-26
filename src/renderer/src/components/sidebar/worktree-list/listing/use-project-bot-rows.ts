import { useMemo } from 'react'
import { useBotHomeWorkspaces, useBots, useBotsEnabled } from '@/lib/bot-catalog'
import type { Bot } from '#shared/bot-types'
import {
  findProjectBot,
  findProjectIdForRepo,
  isProjectOwnedBot,
  resolveProjectBotHostId
} from '#shared/bots/workspaces/project-bot'
import { isBotHome, type BotHomeOwner } from '#shared/bots/workspaces/bot-homes'
import type { FolderWorkspace } from '#shared/folder-workspaces/folder-workspace-types'
import type { Project, ProjectHostSetup } from '#shared/project/project-types'
import type { HostSectionRow } from '#shared/sidebar-list/hosts/host-section-rows'
import type { WorktreeGroupBy } from '#shared/sidebar-list/row-types'
import type { RenderRow } from './render-row'

const EMPTY_GROUPS: readonly BotHomeOwner[] = []

/** Inserts each uncollapsed Project section's built-in Project Bot directly beneath its header. */
export function insertProjectBotRows(args: {
  rows: readonly HostSectionRow[]
  groupBy: WorktreeGroupBy
  collapsedGroups: ReadonlySet<string>
  projects: readonly Pick<Project, 'id' | 'sourceRepoIds' | 'members'>[]
  projectHostSetups: readonly Pick<ProjectHostSetup, 'projectId' | 'repoId'>[]
  projectBots: readonly Bot[]
  botHomes: readonly FolderWorkspace[]
}): RenderRow[] {
  const { rows, groupBy, collapsedGroups, projects, projectHostSetups, projectBots, botHomes } =
    args
  if (groupBy !== 'repo' || projectBots.length === 0 || botHomes.length === 0) {
    return [...rows]
  }
  const result: RenderRow[] = []
  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index]!
    result.push(row)
    if (row.type !== 'header' || !row.repo || row.repeated) {
      continue
    }
    const collapseKey = row.collapseKey ?? row.key
    if (collapsedGroups.has(collapseKey)) {
      continue
    }
    const projectId = findProjectIdForRepo(row.repo, projects, projectHostSetups)
    if (!projectId) {
      continue
    }
    const preferredHostId = row.hostId ?? resolveProjectBotHostId(row.repo)
    const bot = findProjectBot(projectBots, projectId, preferredHostId)
    if (!bot) {
      continue
    }
    const home = botHomes.find((workspace) => isBotHome(workspace, bot))
    if (!home) {
      continue
    }
    result.push({
      type: 'project-bot',
      key: `project-bot:${row.hostId ?? ''}:${row.key}:${bot.hostId}:${bot.id}`,
      sectionKey: row.key,
      projectId,
      bot,
      home,
      groupDepth: row.projectGroupDepth ?? 0
    })
  }
  return result
}

export function useProjectBotSidebarRows(args: {
  rows: readonly HostSectionRow[]
  groupBy: WorktreeGroupBy
  collapsedGroups: ReadonlySet<string>
  projects: readonly Project[]
  projectHostSetups: readonly ProjectHostSetup[]
}): RenderRow[] {
  const botsEnabled = useBotsEnabled()
  const enabled = botsEnabled && args.groupBy === 'repo'
  const allBots = useBots(enabled, 'roster')
  const projectBots = useMemo(
    () => (enabled ? allBots.filter(isProjectOwnedBot) : []),
    [enabled, allBots]
  )
  const botHomes = useBotHomeWorkspaces(projectBots, EMPTY_GROUPS)
  return useMemo(
    () =>
      insertProjectBotRows({
        rows: args.rows,
        groupBy: args.groupBy,
        collapsedGroups: args.collapsedGroups,
        projects: args.projects,
        projectHostSetups: args.projectHostSetups,
        projectBots,
        botHomes
      }),
    [
      args.rows,
      args.groupBy,
      args.collapsedGroups,
      args.projects,
      args.projectHostSetups,
      projectBots,
      botHomes
    ]
  )
}
