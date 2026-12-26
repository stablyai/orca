import { useEffect, useMemo, useState } from 'react'
import { useBotHomeWorkspaces, useBots, useBotsEnabled } from '@/lib/bot-catalog'
import type { Bot } from '#shared/bot-types'
import {
  findProjectBotForHeader,
  findProjectIdForRepo,
  isProjectOwnedBot,
  projectBotHostKey
} from '#shared/bots/workspaces/project-bot'
import { isBotHome, type BotHomeOwner } from '#shared/bots/workspaces/bot-homes'
import type { FolderWorkspace } from '#shared/folder-workspaces/folder-workspace-types'
import type { Project, ProjectHostSetup } from '#shared/project/project-types'
import type { HostSectionRow } from '#shared/sidebar-list/hosts/host-section-rows'
import type { WorktreeGroupBy } from '#shared/sidebar-list/row-types'
import {
  clearRepresentedProjectBotKeys,
  publishRepresentedProjectBotKeys
} from './project-bot-representation'
import type { RenderRow } from './render-row'

const EMPTY_GROUPS: readonly BotHomeOwner[] = []

/** Plans Project Bot rows beneath Project headers and reports every host-qualified bot represented under Projects. */
function planProjectBotRows(args: {
  rows: readonly HostSectionRow[]
  groupBy: WorktreeGroupBy
  collapsedGroups: ReadonlySet<string>
  projects: readonly Pick<Project, 'id' | 'sourceRepoIds' | 'members'>[]
  projectHostSetups: readonly Pick<ProjectHostSetup, 'projectId' | 'repoId'>[]
  projectBots: readonly Bot[]
  botHomes: readonly FolderWorkspace[]
}): { rows: RenderRow[]; representedBotKeys: ReadonlySet<string> } {
  const { rows, groupBy, collapsedGroups, projects, projectHostSetups, projectBots, botHomes } =
    args
  const representedBotKeys = new Set<string>()
  if (groupBy !== 'repo' || projectBots.length === 0 || botHomes.length === 0) {
    return { rows: [...rows], representedBotKeys }
  }
  const result: RenderRow[] = []
  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index]!
    result.push(row)
    if (row.type !== 'header' || !row.repo || row.repeated) {
      continue
    }
    const projectId = findProjectIdForRepo(row.repo, projects, projectHostSetups)
    if (!projectId) {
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
      continue
    }
    const home = botHomes.find((workspace) => isBotHome(workspace, bot))
    if (!home) {
      continue
    }
    // Count representation even while the Project header is collapsed so collapsing doesn't move the bot to upper Bots.
    representedBotKeys.add(projectBotHostKey(bot))
    const collapseKey = row.collapseKey ?? row.key
    if (collapsedGroups.has(collapseKey)) {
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
  return { rows: result, representedBotKeys }
}

export function useProjectBotSidebarRows(args: {
  rows: readonly HostSectionRow[]
  groupBy: WorktreeGroupBy
  collapsedGroups: ReadonlySet<string>
  projects: readonly Project[]
  projectHostSetups: readonly ProjectHostSetup[]
}): RenderRow[] {
  const [owner] = useState(() => Symbol('project-bot-representation'))
  const botsEnabled = useBotsEnabled()
  const enabled = botsEnabled && args.groupBy === 'repo'
  const allBots = useBots(enabled, 'roster')
  const projectBots = useMemo(
    () => (enabled ? allBots.filter(isProjectOwnedBot) : []),
    [enabled, allBots]
  )
  const botHomes = useBotHomeWorkspaces(projectBots, EMPTY_GROUPS)
  const planned = useMemo(
    () =>
      planProjectBotRows({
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
  useEffect(() => {
    publishRepresentedProjectBotKeys(owner, planned.representedBotKeys)
  }, [owner, planned.representedBotKeys])
  useEffect(() => () => clearRepresentedProjectBotKeys(owner), [owner])
  return planned.rows
}
