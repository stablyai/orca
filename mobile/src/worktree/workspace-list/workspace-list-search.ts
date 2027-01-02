import { projectGroupIdFromRepoId } from '../../../../src/shared/folder-workspaces/folder-workspace-worktree'
import type { ProjectGroup } from '../../../../src/shared/project/groups/project-group-types'
import { buildProjectGroupChildIndex } from '../../../../src/shared/project/groups/project-groups'
import { nameSearchMatches, type NameSearchQuery } from '#shared/palette-match/name-search-match'
import type { SectionRepo, Worktree } from './workspace-list-types'

export const EMPTY_COLLAPSED_GROUPS: ReadonlySet<string> = new Set()
const EMPTY_MATCHED_GROUP_IDS: ReadonlySet<string> = new Set()

export type ProjectGroupSearchScope = {
  matchedGroupIds: ReadonlySet<string>
  matchesRow: ((worktree: Worktree) => boolean) | undefined
  matchesRepoName: (repo: SectionRepo) => boolean
}

export function buildProjectGroupSearchScope(
  projectGroups: readonly ProjectGroup[],
  repos: readonly SectionRepo[],
  query: NameSearchQuery | null
): ProjectGroupSearchScope {
  const matchesRepoName = (repo: SectionRepo): boolean =>
    query !== null && nameSearchMatches(query, [repo.displayName])
  if (!query || projectGroups.length === 0) {
    return { matchedGroupIds: EMPTY_MATCHED_GROUP_IDS, matchesRow: undefined, matchesRepoName }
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
    return { matchedGroupIds: EMPTY_MATCHED_GROUP_IDS, matchesRow: undefined, matchesRepoName }
  }
  const matchedRepoIds = new Set<string>()
  for (const repo of repos) {
    if (repo.projectGroupId != null && matchedGroupIds.has(repo.projectGroupId)) {
      matchedRepoIds.add(repo.id)
    }
  }
  return {
    matchedGroupIds,
    matchesRepoName,
    matchesRow: (worktree) => {
      if (matchedRepoIds.has(worktree.repoId)) {
        return true
      }
      if (worktree.workspaceKind === 'folder-workspace') {
        const groupId = projectGroupIdFromRepoId(worktree.repoId)
        return groupId !== null && matchedGroupIds.has(groupId)
      }
      return false
    }
  }
}
