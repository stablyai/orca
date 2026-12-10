import { projectGroupIdFromRepoId } from '../../../../src/shared/folder-workspaces/folder-workspace-worktree'
import type { ProjectGroup } from '../../../../src/shared/project/groups/project-group-types'
import { buildProjectGroupChildIndex } from '../../../../src/shared/project/groups/project-groups'
import {
  nameSearchMatches,
  type NameSearchQuery
} from '../../../../src/shared/palette-match/name-search-match'
import type { SectionRepo, Worktree } from './workspace-list-types'

export const EMPTY_COLLAPSED_GROUPS: ReadonlySet<string> = new Set()
const EMPTY_MATCHED_GROUP_IDS: ReadonlySet<string> = new Set()

export type ProjectGroupSearchScope = {
  matchedGroupIds: ReadonlySet<string>
  matchesRow: ((worktree: Worktree) => boolean) | undefined
}

export function buildProjectGroupSearchScope(
  projectGroups: readonly ProjectGroup[],
  repos: readonly SectionRepo[],
  query: NameSearchQuery | null
): ProjectGroupSearchScope {
  if (!query || projectGroups.length === 0) {
    return { matchedGroupIds: EMPTY_MATCHED_GROUP_IDS, matchesRow: undefined }
  }
  const matchedGroupIds = new Set<string>()
  let childIndex: ReturnType<typeof buildProjectGroupChildIndex> | undefined
  for (const group of projectGroups) {
    if (matchedGroupIds.has(group.id) || !nameSearchMatches(query, [group.name])) {
      continue
    }
    childIndex ??= buildProjectGroupChildIndex(projectGroups)
    const pending = [group.id]
    while (pending.length > 0) {
      const cur = pending.pop()!
      if (!matchedGroupIds.has(cur)) {
        matchedGroupIds.add(cur)
        childIndex.get(cur)?.forEach((c) => !matchedGroupIds.has(c) && pending.push(c))
      }
    }
  }
  if (matchedGroupIds.size === 0) {
    return { matchedGroupIds: EMPTY_MATCHED_GROUP_IDS, matchesRow: undefined }
  }
  const matchedRepoIds = new Set<string>()
  for (const repo of repos) {
    if (repo.projectGroupId != null && matchedGroupIds.has(repo.projectGroupId)) {
      matchedRepoIds.add(repo.id)
    }
  }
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
