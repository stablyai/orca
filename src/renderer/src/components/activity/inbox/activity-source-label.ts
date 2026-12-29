import type { AppState } from '@/store/types'
import { getActivityThreadWorkspaceTitle } from '@/lib/workspace/activity/activity-thread-display'
import {
  EXECUTION_HOST_LABEL_FIELDS,
  selectExecutionHostDisplayLabel
} from '@/runtime/hosts/display/execution-host-display-label'
import { getIndexedWorktreesById } from '@/store/slices/worktrees/listing/worktree-catalog-index'
import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import { parseActivitySourceKey } from '#shared/agent-status/presentation/activity-hidden-sources'
import type { Bot } from '#shared/bot-types'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { getFolderWorkspaceHostId } from '#shared/folder-workspaces/folder-workspace-host-id'
import { getRepoIdFromWorktreeId, getWorktreePathBasenameFromId } from '#shared/worktree/id'
import {
  ACTIVITY_SOURCE_KEY_FIELDS,
  activityBotSourceKey,
  sourceGroup
} from './activity-source-keys'

export const ACTIVITY_SOURCE_LABEL_FIELDS = [
  ...ACTIVITY_SOURCE_KEY_FIELDS,
  ...EXECUTION_HOST_LABEL_FIELDS,
  'worktreesByRepo'
] as const satisfies readonly (keyof AppState)[]

export type ActivitySourceLabelState = Pick<AppState, (typeof ACTIVITY_SOURCE_LABEL_FIELDS)[number]>

function withHost(
  state: ActivitySourceLabelState,
  name: string,
  hostId: ExecutionHostId,
  copyHosts: readonly ExecutionHostId[]
): string {
  return hostId !== LOCAL_EXECUTION_HOST_ID && copyHosts.some((other) => other !== hostId)
    ? `${name} · ${selectExecutionHostDisplayLabel(state, hostId)}`
    : name
}

function withGroup(
  state: ActivitySourceLabelState,
  groupId: string | null | undefined,
  hostId: ExecutionHostId,
  name: string
): string {
  const group = sourceGroup(state, groupId, hostId)?.name.trim()
  return group && group !== name ? `${group} / ${name}` : name
}

/** Until its own host lists a project or folder, another host's copy names it. */
export function activitySourceLabel(
  state: ActivitySourceLabelState,
  bots: readonly Bot[],
  key: string
): string | null {
  const source = parseActivitySourceKey(key)
  if (!source) {
    return null
  }
  const { id, hostId } = source
  switch (source.kind) {
    case 'group': {
      const copies = state.projectGroups.filter((entry) => entry.id === id)
      const name = copies.find((entry) => getRepoExecutionHostId(entry) === hostId)?.name.trim()
      return name ? withHost(state, name, hostId, copies.map(getRepoExecutionHostId)) : null
    }
    case 'repo': {
      const copies = state.repos.filter((entry) => entry.id === id)
      const repo = copies.find((entry) => getRepoExecutionHostId(entry) === hostId) ?? copies[0]
      return repo
        ? withHost(
            state,
            withGroup(state, repo.projectGroupId, hostId, repo.displayName),
            hostId,
            copies.map(getRepoExecutionHostId)
          )
        : null
    }
    case 'folder': {
      const copies = selectFolderWorkspaces(state).filter((entry) => entry.id === id)
      const hosts = copies.map((entry) => getFolderWorkspaceHostId(entry, state.projectGroups))
      const folder = copies[hosts.indexOf(hostId)] ?? copies[0]
      return folder
        ? withHost(
            state,
            withGroup(state, folder.projectGroupId, hostId, folder.name),
            hostId,
            hosts
          )
        : null
    }
    case 'workspace': {
      const copies = getIndexedWorktreesById(selectWorktreesByRepo(state), id)
      const worktree =
        copies.find((entry) => (entry.hostId ?? LOCAL_EXECUTION_HOST_ID) === hostId) ?? copies[0]
      const name = worktree
        ? getActivityThreadWorkspaceTitle(worktree)
        : getWorktreePathBasenameFromId(id)
      const repoId = getRepoIdFromWorktreeId(id)
      const repos = state.repos.filter((entry) => entry.id === repoId)
      return name && withHost(state, name, hostId, repos.map(getRepoExecutionHostId))
    }
    case 'bot':
      return bots.find((bot) => activityBotSourceKey(bot) === key)?.name ?? null
    case 'session':
      return null
  }
}
