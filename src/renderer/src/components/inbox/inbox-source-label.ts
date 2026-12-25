import type { AppState } from '@/store/types'
import { findWorktreeById } from '@/store/github/refresh/worktree-refresh'
import { selectFolderWorkspaceOnHost } from '@/store/folder-workspaces/folder-workspace-record-index'
import { getActivityThreadWorkspaceTitle } from '@/lib/workspace/activity/activity-thread-display'
import { parseWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../../shared/execution-host/execution-host'

const LOCAL = LOCAL_EXECUTION_HOST_ID

/** The store's fields a workspace's name comes from. */
export const INBOX_PLACE_KEYS = [
  'repos',
  'worktreesByRepo',
  'folderWorkspaces',
  'projectGroups',
  'activeWorktreeId',
  'activeWorkspaceExecutionHostId'
] as const

/** What naming a workspace reads of the store. */
export type InboxPlaceState = Readonly<Pick<AppState, (typeof INBOX_PLACE_KEYS)[number]>>

function withGroup(
  state: Pick<AppState, 'projectGroups'>,
  groupId: string | null | undefined,
  name: string
): string {
  const groupName = groupId
    ? state.projectGroups.find((entry) => entry.id === groupId)?.name.trim()
    : undefined
  return groupName && groupName !== name ? `${groupName} / ${name}` : name
}

/** The project, or this computer's when its id is registered on several hosts. */
function repoById(state: Pick<AppState, 'repos'>, repoId: string) {
  const rows = state.repos.filter((repo) => repo.id === repoId)
  return rows.length <= 1
    ? (rows[0] ?? null)
    : (rows.find((repo) => getRepoExecutionHostId(repo) === LOCAL) ?? null)
}

/** Names a workspace by its project (and group) and branch, so renaming either renames the label; null
 *  when Orca doesn't know the workspace. */
export function selectInboxWorkspaceLabel(
  state: InboxPlaceState,
  worktreeId: string
): string | null {
  const scope = parseWorkspaceKey(worktreeId)
  if (scope?.type === 'folder') {
    const folder = selectFolderWorkspaceOnHost(state, scope.folderWorkspaceId, LOCAL)
    return folder ? withGroup(state, folder.projectGroupId, folder.name) : null
  }
  const worktree = findWorktreeById(state, worktreeId, LOCAL)
  if (!worktree) {
    return null
  }
  const repo = repoById(state, worktree.repoId)
  if (!repo) {
    return getActivityThreadWorkspaceTitle(worktree)
  }
  const project = withGroup(state, repo.projectGroupId, repo.displayName)
  // Linked worktrees of one project would otherwise share a label.
  return worktree.isMainWorktree
    ? project
    : `${project} · ${getActivityThreadWorkspaceTitle(worktree)}`
}
