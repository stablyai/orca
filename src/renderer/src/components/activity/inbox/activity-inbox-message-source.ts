import type { AppState } from '@/store/types'
import { findWorktreeById } from '@/store/github/refresh/worktree-refresh'
import { selectFolderWorkspaceOnHost } from '@/store/workspaces/catalog/folder-workspace-record-index'
import { getConnectionIdForWorktreeCopy } from '@/lib/workspace/ownership/connection-owner-resolution'
import { getKnownExecutionHostIdForWorktree } from '@/lib/workspace/ownership/worktree-runtime-owner'
import { workspaceOwnerKeys } from '@/lib/workspace/ownership/worktree-runtime-owner-state'
import { getActivityThreadWorkspaceTitle } from '@/lib/workspace/activity/activity-thread-display'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { parseWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { getWorktreePathBasenameFromId } from '#shared/worktree/id'
import type { HostedOwnerMessage } from '@/lib/owner-messages/owner-messages'
import type { AgentPaneThread } from '../threads/activity-thread-types'

export const MESSAGE_SOURCE_KEYS = workspaceOwnerKeys

type SourceState = Pick<AppState, (typeof MESSAGE_SOURCE_KEYS)[number]>

export function selectProvenMessageHostId(
  state: SourceState,
  worktreeId: string,
  thread: AgentPaneThread | null
): ExecutionHostId | null {
  const host = parseExecutionHostId(
    thread?.worktree.hostId ?? getKnownExecutionHostIdForWorktree(state, worktreeId)
  )
  if (!host || host.kind === 'runtime') {
    return null
  }
  return getConnectionIdForWorktreeCopy(state, worktreeId, host.id) === undefined ? null : host.id
}

export function selectMessageHostId(
  state: SourceState,
  worktreeId: string,
  thread: AgentPaneThread | null
): ExecutionHostId | null {
  return (
    selectProvenMessageHostId(state, worktreeId, thread) ??
    (getConnectionIdForWorktreeCopy(state, worktreeId, LOCAL_EXECUTION_HOST_ID) === undefined
      ? null
      : LOCAL_EXECUTION_HOST_ID)
  )
}

export function selectMessageWorkspaceHostId(
  state: SourceState,
  { host, message }: HostedOwnerMessage,
  thread: AgentPaneThread | null
): ExecutionHostId | null {
  return message.worktreeId && host.hostId === LOCAL_EXECUTION_HOST_ID
    ? selectMessageHostId(state, message.worktreeId, thread)
    : host.hostId
}

function withGroup(state: SourceState, groupId: string | null | undefined, name: string): string {
  const group = state.projectGroups.find((entry) => entry.id === groupId)?.name.trim()
  return group && group !== name ? `${group} / ${name}` : name
}

export function selectMessageSourceLabel(
  state: SourceState,
  worktreeId: string,
  hostId: ExecutionHostId
): string | null {
  const scope = parseWorkspaceKey(worktreeId)
  if (scope?.type === 'folder') {
    const folder = selectFolderWorkspaceOnHost(state, scope.folderWorkspaceId, hostId)
    return folder ? withGroup(state, folder.projectGroupId, folder.name) : null
  }
  const worktree = findWorktreeById(state, worktreeId, hostId)
  if (!worktree) {
    return getWorktreePathBasenameFromId(worktreeId)
  }
  const rows = state.repos.filter((repo) => repo.id === worktree.repoId)
  const repo = rows.find((row) => getRepoExecutionHostId(row) === hostId) ?? rows[0]
  if (!repo) {
    return getActivityThreadWorkspaceTitle(worktree)
  }
  const project = withGroup(state, repo.projectGroupId, repo.displayName)
  return worktree.isMainWorktree
    ? project
    : `${project} · ${getActivityThreadWorkspaceTitle(worktree)}`
}
