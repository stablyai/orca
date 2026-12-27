// Which group, project, workspace and agent session a row belongs to, as stable keys that survive renames.
import type { AppState } from '@/store/types'
import { botRefKey, type BotRef } from '@/lib/bot-hosts'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import type { Bot } from '#shared/bot-types'
import { getRepoIdFromWorktreeId } from '#shared/worktree/id'
import { folderWorkspaceKey, parseWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { botOfWorkspace } from './activity-inbox-bot-workspace'

/** Where a row comes from. `bot` left out means "look it up by the workspace". */
export type ActivitySourceOrigin = {
  worktreeId: string
  hostId?: Parameters<typeof botOfWorkspace>[2]['hostId']
  bot?: Bot | null
  /** The agent session's key, for a row one session wrote. */
  session?: string | null
}

/** `path` runs coarse to fine: group, project (repo, folder workspace or bot), workspace, session. */
export type ActivitySourceKeys = { path: string[]; bot: Bot | null }

export const activityBotSourceKey = (bot: BotRef): string => `bot:${botRefKey(bot)}`

export const botSourceOrigin = (bot: Bot): ActivitySourceOrigin => ({
  worktreeId: folderWorkspaceKey(bot.folderWorkspaceId),
  hostId: bot.hostId,
  bot
})

function groupKey(state: AppState, groupId: string | null | undefined): string[] {
  return groupId && state.projectGroups.some((group) => group.id === groupId)
    ? [`group:${groupId}`]
    : []
}

function workspacePath(state: AppState, worktreeId: string): string[] {
  const scope = parseWorkspaceKey(worktreeId)
  if (scope?.type === 'folder') {
    const id = scope.folderWorkspaceId
    const folder = selectFolderWorkspaces(state).find((entry) => entry.id === id)
    return [...groupKey(state, folder?.projectGroupId), `folder:${id}`]
  }
  const repoId = getRepoIdFromWorktreeId(worktreeId)
  const repo = state.repos.find((entry) => entry.id === repoId)
  return repo
    ? [...groupKey(state, repo.projectGroupId), `repo:${repoId}`, `workspace:${worktreeId}`]
    : [`workspace:${worktreeId}`]
}

export function activitySourceKeys(
  state: AppState,
  bots: readonly Bot[],
  { worktreeId, hostId, bot: known, session }: ActivitySourceOrigin
): ActivitySourceKeys {
  const bot = known === undefined ? botOfWorkspace(state, bots, { id: worktreeId, hostId }) : known
  const path = bot ? [activityBotSourceKey(bot)] : workspacePath(state, worktreeId)
  return { path: session ? [...path, session] : path, bot }
}
