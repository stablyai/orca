import { projectGroupIdFromRepoId } from '../../../../src/shared/folder-workspaces/folder-workspace-worktree'
import type { ProjectGroup } from '../../../../src/shared/project/groups/project-group-types'
import { buildProjectGroupChildIndex } from '../../../../src/shared/project/groups/project-groups'
import { foldSearchText } from '#shared/locale-lowercase-index'
import {
  type ComposedSearchQuery,
  includesComposedSearchText,
  toSearchWords
} from '#shared/quick-open/quick-open-path-search'
import type { SectionRepo, Worktree } from './workspace-list-types'
import { shortBranchName } from '../row-presentation/worktree-display-name'

export const EMPTY_COLLAPSED_GROUPS: ReadonlySet<string> = new Set()
const EMPTY_MATCHED_GROUP_IDS: ReadonlySet<string> = new Set()

export type ProjectGroupSearchScope = {
  matchedGroupIds: ReadonlySet<string>
  matchesRow: ((worktree: Worktree) => boolean) | undefined
  matchesRepoName: (repo: SectionRepo) => boolean
}

export function matchesSearchWords(text: string, words: readonly ComposedSearchQuery[]): boolean {
  const folded = foldSearchText(text)
  return words.every((word) => includesComposedSearchText(folded, word))
}

export function rowMatchesSearchWords(
  row: Worktree,
  words: readonly ComposedSearchQuery[]
): boolean {
  return matchesSearchWords(
    `${row.displayName}\n${shortBranchName(row.branch)}\n${row.repo}`,
    words
  )
}

export function buildProjectGroupSearchScope(
  projectGroups: readonly ProjectGroup[],
  repos: readonly SectionRepo[],
  query: string
): ProjectGroupSearchScope {
  const searchWords = toSearchWords(query)
  const matchesRepoName = (repo: SectionRepo): boolean =>
    matchesSearchWords(repo.displayName, searchWords)
  if (!query || projectGroups.length === 0) {
    return { matchedGroupIds: EMPTY_MATCHED_GROUP_IDS, matchesRow: undefined, matchesRepoName }
  }
  const matchedGroupIds = new Set<string>()
  let childIndex: ReturnType<typeof buildProjectGroupChildIndex> | undefined
  for (const group of projectGroups) {
    if (matchedGroupIds.has(group.id) || !matchesSearchWords(group.name, searchWords)) {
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
