import { projectGroupIdFromRepoId } from '../../../../src/shared/folder-workspaces/folder-workspace-worktree'
import type { ProjectGroup } from '../../../../src/shared/project/groups/project-group-types'
import {
  buildProjectGroupChildIndex,
  collectProjectGroupSubtreeIds
} from '../../../../src/shared/project/groups/project-groups'
import type { SectionRepo, Worktree } from './workspace-list-types'

export const EMPTY_COLLAPSED_GROUPS: ReadonlySet<string> = new Set()
const EMPTY_MATCHED_GROUP_IDS: ReadonlySet<string> = new Set()

export function groupWorktreesByKey<T>(
  items: readonly T[],
  keyOf: (item: T) => string
): Map<string, T[]> {
  const byKey = new Map<string, T[]>()
  for (const item of items) {
    const key = keyOf(item)
    const list = byKey.get(key)
    if (list) {
      list.push(item)
    } else {
      byKey.set(key, [item])
    }
  }
  return byKey
}

export type ProjectGroupSearchScope = {
  matchedGroupIds: ReadonlySet<string>
  matchesRow: ((worktree: Worktree) => boolean) | undefined
}

export function buildProjectGroupSearchScope(
  projectGroups: readonly ProjectGroup[],
  repos: readonly SectionRepo[],
  query: string
): ProjectGroupSearchScope {
  if (!query || projectGroups.length === 0) {
    return { matchedGroupIds: EMPTY_MATCHED_GROUP_IDS, matchesRow: undefined }
  }
  const matchedGroupIds = new Set<string>()
  let childIndex: ReturnType<typeof buildProjectGroupChildIndex> | undefined
  for (const group of projectGroups) {
    if (matchedGroupIds.has(group.id) || !group.name.toLowerCase().includes(query)) {
      continue
    }
    childIndex ??= buildProjectGroupChildIndex(projectGroups)
    for (const id of collectProjectGroupSubtreeIds(childIndex, group.id)) {
      matchedGroupIds.add(id)
    }
  }
  if (matchedGroupIds.size === 0) {
    return { matchedGroupIds: EMPTY_MATCHED_GROUP_IDS, matchesRow: undefined }
  }
  const matchedRepoIds = new Set(
    repos
      .filter((repo) => repo.projectGroupId != null && matchedGroupIds.has(repo.projectGroupId))
      .map((repo) => repo.id)
  )
  return {
    matchedGroupIds,
    matchesRow: (worktree) => {
      if (worktree.workspaceKind === 'folder-workspace') {
        const groupId = projectGroupIdFromRepoId(worktree.repoId)
        return groupId !== null && matchedGroupIds.has(groupId)
      }
      return matchedRepoIds.has(worktree.repoId)
    }
  }
}
