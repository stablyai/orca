import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useMemo } from 'react'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import { splitWorktreeId } from '../../../../../../shared/worktree/id'

const MAX_EXTERNAL_REPOS = 3

/** Projects other than the parent's that its child workspaces live in, in first-child order. */
export function selectLineageChildExternalRepos(
  repos: readonly Repo[],
  childWorktreeIds: readonly string[],
  parentRepoId: string
): Repo[] {
  const seen = new Set<string>([parentRepoId])
  const external: Repo[] = []
  for (const childId of childWorktreeIds) {
    const repoId = splitWorktreeId(childId)?.repoId
    if (!repoId || seen.has(repoId)) {
      continue
    }
    seen.add(repoId)
    const repo = repos.find((candidate) => candidate.id === repoId)
    if (repo) {
      external.push(repo)
    }
  }
  return external.slice(0, MAX_EXTERNAL_REPOS)
}

export function useLineageChildExternalRepos(
  childWorktreeIds: readonly string[],
  parentRepoId: string
): Repo[] {
  const repos = useAppStoreKey('repos')
  return useMemo(
    () => selectLineageChildExternalRepos(repos, childWorktreeIds, parentRepoId),
    [repos, childWorktreeIds, parentRepoId]
  )
}
