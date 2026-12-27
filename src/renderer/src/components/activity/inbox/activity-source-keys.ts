// Which project and session a workspace's rows belong to, as stable keys that survive renames.
import type { AppState } from '@/store/types'
import { botRefKey, type BotRef } from '@/lib/bot-hosts'
import type { Bot } from '../../../../../shared/bot-types'
import { getRepoIdFromWorktreeId } from '../../../../../shared/worktree/id'
import {
  folderWorkspaceKey,
  parseWorkspaceKey
} from '../../../../../shared/workspace/identity/workspace-scope'
import { botOfWorkspace } from './activity-inbox-bot-workspace'

/** Where a row comes from. `bot` left out means "look it up by the workspace". */
export type ActivitySourceOrigin = {
  worktreeId: string
  hostId?: Parameters<typeof botOfWorkspace>[2]['hostId']
  bot?: Bot | null
}

/** A project is a repo, a folder workspace or a bot; only a repo's worktrees are sessions under it. */
export type ActivitySourceKeys = { project: string; session: string | null; bot: Bot | null }

export const activityBotSourceKey = (bot: BotRef): string => `bot:${botRefKey(bot)}`

export const botSourceOrigin = (bot: Bot): ActivitySourceOrigin => ({
  worktreeId: folderWorkspaceKey(bot.folderWorkspaceId),
  hostId: bot.hostId,
  bot
})

export function activitySourceKeys(
  state: AppState,
  bots: readonly Bot[],
  { worktreeId, hostId, bot: known }: ActivitySourceOrigin
): ActivitySourceKeys {
  const bot = known === undefined ? botOfWorkspace(state, bots, { id: worktreeId, hostId }) : known
  if (bot) {
    return { project: activityBotSourceKey(bot), session: null, bot }
  }
  const scope = parseWorkspaceKey(worktreeId)
  if (scope?.type === 'folder') {
    return { project: `folder:${scope.folderWorkspaceId}`, session: null, bot: null }
  }
  const repoId = getRepoIdFromWorktreeId(worktreeId)
  return state.repos.some((repo) => repo.id === repoId)
    ? { project: `repo:${repoId}`, session: `workspace:${worktreeId}`, bot: null }
    : { project: `workspace:${worktreeId}`, session: null, bot: null }
}
