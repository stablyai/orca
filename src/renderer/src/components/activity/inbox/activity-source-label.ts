// Names a source key from the store, so renaming a project, group or workspace renames its filter row.
import type { AppState } from '@/store/types'
import { getActivityThreadWorkspaceTitle } from '@/lib/workspace/activity/activity-thread-display'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import type { Bot } from '#shared/bot-types'
import {
  getRepoExecutionHostId,
  parseExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { getFolderWorkspaceHostId } from '#shared/folder-workspaces/folder-workspace-host-id'
import { getRepoIdFromWorktreeId, getWorktreePathBasenameFromId } from '#shared/worktree/id'
import { activityBotSourceKey, parseHostedSourceId, sourceGroup } from './activity-source-keys'

function remoteHostName(state: AppState, hostId: ExecutionHostId): string | null {
  const host = parseExecutionHostId(hostId)
  switch (host?.kind) {
    case 'ssh':
      return state.sshTargetLabels.get(host.targetId)?.trim() || host.targetId
    case 'runtime':
      return (
        state.runtimeEnvironments.find((entry) => entry.id === host.environmentId)?.name.trim() ||
        host.environmentId
      )
    case 'local':
    case undefined:
      return null
  }
}

/** Names the computer of a remote copy only while another host has one under the same id. */
function withHost(
  state: AppState,
  name: string,
  hostId: ExecutionHostId,
  copyHosts: readonly ExecutionHostId[]
): string {
  const host = copyHosts.some((other) => other !== hostId) ? remoteHostName(state, hostId) : null
  return host ? `${name} · ${host}` : name
}

function withGroup(
  state: AppState,
  groupId: string | null | undefined,
  hostId: ExecutionHostId,
  name: string
): string {
  const group = sourceGroup(state, groupId, hostId)?.name.trim()
  return group && group !== name ? `${group} / ${name}` : name
}

/** The label of a source key, or null when Orca no longer knows it. */
export function activitySourceLabel(
  state: AppState,
  bots: readonly Bot[],
  key: string
): string | null {
  const split = key.indexOf(':')
  const { id, hostId } = parseHostedSourceId(key.slice(split + 1))
  switch (key.slice(0, split)) {
    case 'group': {
      const copies = state.projectGroups.filter((entry) => entry.id === id)
      const name = copies.find((entry) => getRepoExecutionHostId(entry) === hostId)?.name.trim()
      return name ? withHost(state, name, hostId, copies.map(getRepoExecutionHostId)) : null
    }
    case 'repo': {
      const copies = state.repos.filter((entry) => entry.id === id)
      const repo = copies.find((entry) => getRepoExecutionHostId(entry) === hostId)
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
      const folder = copies[hosts.indexOf(hostId)]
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
      // A server's SSH workspace is keyed by the server, not by its own host.
      const worktree = state.getKnownWorktreeById(id, hostId) ?? state.getKnownWorktreeById(id)
      const name = worktree
        ? getActivityThreadWorkspaceTitle(worktree)
        : getWorktreePathBasenameFromId(id)
      const repoId = getRepoIdFromWorktreeId(id)
      const copies = state.repos.filter((entry) => entry.id === repoId)
      return name && withHost(state, name, hostId, copies.map(getRepoExecutionHostId))
    }
    case 'bot':
      return bots.find((bot) => activityBotSourceKey(bot) === key)?.name ?? null
    default:
      return null
  }
}
