import type { ExecutionHostId } from '../../../../src/shared/execution-host/execution-host'
import { isRepoHiddenFromProjects } from '../../../../src/shared/project/catalog/hidden-projects'
import {
  getRepoHostIdentity,
  getRepoHostIdentityForParts,
  type HostScopedRepoKey
} from '../../../../src/shared/repository/repo-host-identity'
import { projectGroupIdFromRepoId } from '../../../../src/shared/folder-workspaces/folder-workspace-worktree'
import type { ProjectGroup } from '../../../../src/shared/project/groups/project-group-types'
import { buildProjectGroupChildIndex } from '../../../../src/shared/project/groups/project-groups'
import {
  includesComposedSearchText,
  toComposedSearchQuery
} from '../../../../src/shared/quick-open/quick-open-path-search'
import { resolveWorktreeHostId } from '../row-presentation/worktree-host-context-labels'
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
  query: string,
  repoHostIdByRepoId: ReadonlyMap<string, ExecutionHostId> = new Map()
): ProjectGroupSearchScope {
  const searchQuery = toComposedSearchQuery(query)
  const matchesRepoName = (repo: SectionRepo): boolean =>
    includesComposedSearchText(repo.displayName.toLowerCase(), searchQuery)
  if (!query || projectGroups.length === 0) {
    return { matchedGroupIds: EMPTY_MATCHED_GROUP_IDS, matchesRow: undefined, matchesRepoName }
  }
  const matchedGroupIds = new Set<string>()
  let childIndex: ReturnType<typeof buildProjectGroupChildIndex> | undefined
  for (const group of projectGroups) {
    if (
      matchedGroupIds.has(group.id) ||
      !includesComposedSearchText(group.name.toLowerCase(), searchQuery)
    ) {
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
  // Project group membership belongs to the registration on that computer. A copy on
  // another host may have the same repo id without belonging to the matched group.
  const matchedRepos = new Set<HostScopedRepoKey>()
  for (const repo of repos) {
    if (
      repo.projectGroupId != null &&
      matchedGroupIds.has(repo.projectGroupId) &&
      !isRepoHiddenFromProjects(repo)
    ) {
      matchedRepos.add(getRepoHostIdentity(repo))
    }
  }
  return {
    matchedGroupIds,
    matchesRepoName,
    matchesRow: (worktree) => {
      if (worktree.workspaceKind === 'folder-workspace') {
        const groupId = projectGroupIdFromRepoId(worktree.repoId)
        return groupId !== null && matchedGroupIds.has(groupId)
      }
      const host = resolveWorktreeHostId(worktree, repoHostIdByRepoId)
      return matchedRepos.has(getRepoHostIdentityForParts(worktree.repoId, host))
    }
  }
}
