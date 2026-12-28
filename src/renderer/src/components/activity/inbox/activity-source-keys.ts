// Which group, project, workspace and agent session a row belongs to, as stable keys that survive renames.
import type { AppState } from '@/store/types'
import { botRefKey, type BotRef } from '@/lib/bot-hosts'
import { findIndexedRepoOwnerForHost } from '@/lib/workspace/ownership/repo-owner-index'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import type { Bot } from '#shared/bot-types'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { getFolderWorkspaceHostId } from '#shared/folder-workspaces/folder-workspace-host-id'
import { getRepoIdFromWorktreeId } from '#shared/worktree/id'
import { folderWorkspaceKey, parseWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { botOfWorkspace } from './activity-inbox-bot-workspace'

/** Where a row comes from. `bot` left out means "look it up by the workspace". */
export type ActivitySourceOrigin = {
  worktreeId: string
  hostId?: Parameters<typeof botOfWorkspace>[2]['hostId']
  /** The paired server that lists the workspace; its SSH workspaces carry their own `hostId`. */
  runtimeOwnerEnvironmentId?: string | null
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

/** Two hosts can hold copies under one id, so another host's copy names it; this computer's stays bare. */
const hostedSourceId = (id: string, hostId: ExecutionHostId): string =>
  hostId === LOCAL_EXECUTION_HOST_ID ? id : `${hostId}\0${id}`

export function parseHostedSourceId(hosted: string): { id: string; hostId: ExecutionHostId } {
  const split = hosted.indexOf('\0')
  return {
    id: hosted.slice(split + 1),
    hostId: parseExecutionHostId(hosted.slice(0, Math.max(split, 0)))?.id ?? LOCAL_EXECUTION_HOST_ID
  }
}

/** The group on the member's host, else this computer's, which also holds SSH projects. */
export function sourceGroup(
  state: Pick<AppState, 'projectGroups'>,
  groupId: string | null | undefined,
  hostId: ExecutionHostId
): AppState['projectGroups'][number] | undefined {
  const copies = groupId ? state.projectGroups.filter((group) => group.id === groupId) : []
  return (
    copies.find((group) => getRepoExecutionHostId(group) === hostId) ??
    copies.find((group) => getRepoExecutionHostId(group) === LOCAL_EXECUTION_HOST_ID)
  )
}

function groupKey(
  state: AppState,
  groupId: string | null | undefined,
  hostId: ExecutionHostId
): string[] {
  const group = sourceGroup(state, groupId, hostId)
  return group ? [`group:${hostedSourceId(group.id, getRepoExecutionHostId(group))}`] : []
}

function workspacePath(
  state: AppState,
  worktreeId: string,
  rowHostId: ExecutionHostId | undefined,
  ownerEnvironmentId: string | null | undefined
): string[] {
  const scope = parseWorkspaceKey(worktreeId)
  if (scope?.type === 'folder') {
    const id = scope.folderWorkspaceId
    const copies = selectFolderWorkspaces(state).filter((entry) => entry.id === id)
    const hostOf = (entry: (typeof copies)[number]): ExecutionHostId =>
      getFolderWorkspaceHostId(entry, state.projectGroups)
    const folder = rowHostId ? copies.find((entry) => hostOf(entry) === rowHostId) : copies[0]
    const hostId = rowHostId ?? (folder ? hostOf(folder) : LOCAL_EXECUTION_HOST_ID)
    return [
      ...groupKey(state, folder?.projectGroupId, hostId),
      `folder:${hostedSourceId(id, hostId)}`
    ]
  }
  const repoId = getRepoIdFromWorktreeId(worktreeId)
  const ownerHostId = ownerEnvironmentId ? toRuntimeExecutionHostId(ownerEnvironmentId) : null
  const repo = rowHostId
    ? ((ownerHostId && findIndexedRepoOwnerForHost(state.repos, repoId, ownerHostId)) ??
      findIndexedRepoOwnerForHost(state.repos, repoId, rowHostId))
    : state.repos.find((entry) => entry.id === repoId)
  const hostId = repo
    ? getRepoExecutionHostId(repo)
    : (ownerHostId ?? rowHostId ?? LOCAL_EXECUTION_HOST_ID)
  const workspace = `workspace:${hostedSourceId(worktreeId, hostId)}`
  // Another host's copy still says this is a project's, while this host's project list loads.
  return repo || state.repos.some((entry) => entry.id === repoId)
    ? [
        ...groupKey(state, repo?.projectGroupId, hostId),
        `repo:${hostedSourceId(repoId, hostId)}`,
        workspace
      ]
    : [workspace]
}

export function activitySourceKeys(
  state: AppState,
  bots: readonly Bot[],
  { worktreeId, hostId, runtimeOwnerEnvironmentId, bot: known, session }: ActivitySourceOrigin
): ActivitySourceKeys {
  const bot = known === undefined ? botOfWorkspace(state, bots, { id: worktreeId, hostId }) : known
  const path = bot
    ? [activityBotSourceKey(bot)]
    : workspacePath(state, worktreeId, hostId, runtimeOwnerEnvironmentId)
  return { path: session ? [...path, session] : path, bot }
}
