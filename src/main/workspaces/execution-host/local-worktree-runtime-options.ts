import { getIndexedWorktreeRepoIdsByComparableLocalPath } from '../../persistence/loading-store/worktree-metadata/worktree-meta-structure-index'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import {
  getLocalProjectWorktreeGitOptions,
  type LocalProjectWorktreeGitOptions
} from './project-runtime-git-options'
import { splitWorktreeId } from '#shared/worktree/id'
import { comparableLocalPath } from '../../filesystem/comparable-local-path'
import type { Repo } from '#shared/repository/repo-types'

function getCandidateLocalWorktreePaths(
  worktreePath: string,
  resolvedWorktreePath: string
): Set<string> {
  return new Set([worktreePath, resolvedWorktreePath].map(comparableLocalPath))
}

function collectRepoIdsWithRegisteredWorktreeMeta(
  store: RuntimeStore,
  candidatePaths: Set<string>
): Set<string> {
  const worktreeMeta =
    typeof store.getAllWorktreeMeta === 'function' ? store.getAllWorktreeMeta() : undefined
  const repoIds = new Set<string>()
  if (worktreeMeta) {
    const matches = Array.from(candidatePaths, (path) =>
      getIndexedWorktreeRepoIdsByComparableLocalPath(worktreeMeta, path)
    )
    if (matches.every((ids) => ids !== null)) {
      for (const ids of matches) {
        for (const id of ids) {
          repoIds.add(id)
        }
      }
      return repoIds
    }
    for (const worktreeId in worktreeMeta) {
      if (!Object.hasOwn(worktreeMeta, worktreeId)) {
        continue
      }
      const parsed = splitWorktreeId(worktreeId)
      if (parsed && candidatePaths.has(comparableLocalPath(parsed.worktreePath))) {
        repoIds.add(parsed.repoId)
      }
    }
  }
  return repoIds
}

export function getLocalRepoForRegisteredWorktree(
  store: RuntimeStore,
  worktreePath: string,
  resolvedWorktreePath: string
): Repo | undefined {
  if (typeof store.getRepos !== 'function') {
    return undefined
  }

  const candidatePaths = getCandidateLocalWorktreePaths(worktreePath, resolvedWorktreePath)
  let repoIdsWithMeta: Set<string> | undefined
  return store
    .getRepos()
    .find(
      (repo) =>
        !repo.connectionId &&
        (candidatePaths.has(comparableLocalPath(repo.path)) ||
          (repoIdsWithMeta ??= collectRepoIdsWithRegisteredWorktreeMeta(store, candidatePaths)).has(
            repo.id
          ))
    )
}

/** Reuse a resolved repo without scanning worktree metadata again. */
export function getLocalGitOptionsForRepo(
  store: RuntimeStore,
  repo: Repo | undefined
): LocalProjectWorktreeGitOptions {
  if (!repo || typeof store.getSettings !== 'function') {
    return {}
  }
  // Match project Git/terminal runtime even for Windows-spelled paths.
  return getLocalProjectWorktreeGitOptions(store, repo)
}

export function getLocalGitOptionsForRegisteredWorktree(
  store: RuntimeStore,
  worktreePath: string,
  resolvedWorktreePath: string
): LocalProjectWorktreeGitOptions {
  if (typeof store.getSettings !== 'function') {
    return {}
  }

  return getLocalGitOptionsForRepo(
    store,
    getLocalRepoForRegisteredWorktree(store, worktreePath, resolvedWorktreePath)
  )
}

export function getLocalMarkdownListingOptionsForRegisteredWorktree(
  store: RuntimeStore,
  worktreePath: string,
  resolvedWorktreePath: string
): LocalProjectWorktreeGitOptions & { excludePathPrefixes: readonly string[] } {
  const repo = getLocalRepoForRegisteredWorktree(store, worktreePath, resolvedWorktreePath)
  return {
    ...getLocalGitOptionsForRepo(store, repo),
    excludePathPrefixes: repo?.markdownExcludedPaths ?? []
  }
}
