// Names a source key from the store, so renaming a project, group or workspace renames its filter row.
import type { AppState } from '@/store/types'
import { getActivityThreadWorkspaceTitle } from '@/lib/workspace/activity/activity-thread-display'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import type { Bot } from '#shared/bot-types'
import { getWorktreePathBasenameFromId } from '#shared/worktree/id'
import { activityBotSourceKey } from './activity-source-keys'

function withGroup(state: AppState, groupId: string | null | undefined, name: string): string {
  const group = groupId
    ? state.projectGroups.find((entry) => entry.id === groupId)?.name.trim()
    : undefined
  return group && group !== name ? `${group} / ${name}` : name
}

/** The label of a source key, or null when Orca no longer knows it. */
export function activitySourceLabel(
  state: AppState,
  bots: readonly Bot[],
  key: string
): string | null {
  const split = key.indexOf(':')
  const id = key.slice(split + 1)
  switch (key.slice(0, split)) {
    case 'group':
      return state.projectGroups.find((entry) => entry.id === id)?.name.trim() || null
    case 'repo': {
      const repo = state.repos.find((entry) => entry.id === id)
      return repo ? withGroup(state, repo.projectGroupId, repo.displayName) : null
    }
    case 'folder': {
      const folder = selectFolderWorkspaces(state).find((entry) => entry.id === id)
      return folder ? withGroup(state, folder.projectGroupId, folder.name) : null
    }
    case 'workspace': {
      const worktree = state.getKnownWorktreeById(id)
      return worktree
        ? getActivityThreadWorkspaceTitle(worktree)
        : getWorktreePathBasenameFromId(id)
    }
    case 'bot':
      return bots.find((bot) => activityBotSourceKey(bot) === key)?.name ?? null
    default:
      return null
  }
}
