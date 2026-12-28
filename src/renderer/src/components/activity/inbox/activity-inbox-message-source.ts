// Where a message came from: the computer its workspace is on, and the place's name, led by its project.
import type { AppState } from '@/store/types'
import { findWorktreeById } from '@/store/github/refresh/worktree-refresh'
import { selectFolderWorkspaceOnHost } from '@/store/workspaces/catalog/folder-workspace-record-index'
import {
  getConnectionIdForWorktreeCopy,
  getConnectionIdFromState
} from '@/lib/workspace/ownership/connection-owner-resolution'
import { getActivityThreadWorkspaceTitle } from '@/lib/workspace/activity/activity-thread-display'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  toSshExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { parseWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { getWorktreePathBasenameFromId } from '#shared/worktree/id'
import type { AgentPaneThread } from '../threads/activity-thread-types'

/** The store fields both selectors here read. */
export const MESSAGE_SOURCE_KEYS = [
  'repos',
  'projectGroups',
  'folderWorkspaces',
  'worktreesByRepo',
  'activeWorktreeId',
  'activeWorkspaceExecutionHostId'
] as const

type SourceState = Pick<AppState, (typeof MESSAGE_SOURCE_KEYS)[number]>

/**
 * The computer a message's workspace is on: its writer is on this one, so the workspace is local or one
 * this computer reaches over SSH. Null while no single owner names it.
 */
export function selectProvenMessageHostId(
  state: SourceState,
  worktreeId: string,
  thread: AgentPaneThread | null
): ExecutionHostId | null {
  const listed = parseExecutionHostId(thread?.worktree.hostId)
  if (listed && listed.kind !== 'runtime') {
    return listed.id
  }
  const connectionId = getConnectionIdFromState(state, worktreeId)
  if (connectionId === undefined) {
    return null
  }
  const hostId =
    connectionId === null ? LOCAL_EXECUTION_HOST_ID : toSshExecutionHostId(connectionId)
  // A server's workspace also resolves to null or its nested SSH target: only a copy on that host proves it.
  return getConnectionIdForWorktreeCopy(state, worktreeId, hostId) === undefined ? null : hostId
}

/** The same to name the place by; of several copies this computer's, which proves nothing about its files. */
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

function withGroup(state: SourceState, groupId: string | null | undefined, name: string): string {
  const group = state.projectGroups.find((entry) => entry.id === groupId)?.name.trim()
  return group && group !== name ? `${group} / ${name}` : name
}

/** "Project · workspace" as the workspace is named now, so renaming either renames the label. */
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
  // Linked worktrees of one project would otherwise share a label.
  return worktree.isMainWorktree
    ? project
    : `${project} · ${getActivityThreadWorkspaceTitle(worktree)}`
}
