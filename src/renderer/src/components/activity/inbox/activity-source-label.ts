// Names a source key from the store, so renaming a project, group or workspace renames its filter row.
import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import { getActivityThreadWorkspaceTitle } from '@/lib/workspace/activity/activity-thread-display'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import type { Bot } from '#shared/bot-types'
import { getWorktreePathBasenameFromId } from '#shared/worktree/id'
import { activityBotSourceKey, type ActivitySourceKeys } from './activity-source-keys'
import { activitySourceTree, type ActivitySourceNode } from './activity-source-filter'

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

/** The source tree, named from the store as it is now; a hook's memo says when to rebuild it. */
export function namedActivitySourceTree(
  rows: readonly ActivitySourceKeys[],
  hiddenRows: readonly ActivitySourceKeys[],
  hidden: ReadonlySet<string>,
  bots: readonly Bot[],
  unknownLabel: string
): ActivitySourceNode[] {
  const state = useAppStore.getState()
  return activitySourceTree(
    rows,
    hiddenRows,
    hidden,
    (key) => activitySourceLabel(state, bots, key) ?? unknownLabel
  )
}
