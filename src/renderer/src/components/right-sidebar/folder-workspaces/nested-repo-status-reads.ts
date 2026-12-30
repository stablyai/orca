import type { FsChangedPayload } from '#shared/file-watch/filesystem-change-event'
import {
  createNormalizedPathInsideOrEqualMatcher,
  normalizeRuntimePathForComparison
} from '#shared/file-access/cross-platform-path'
import { DEFAULT_GIT_STATUS_LIMIT } from '#shared/git/status/git-status-limit'
import type {
  MultiRepoRepositoryStatus,
  MultiRepoStatusSelection,
  MultiRepoWorkspaceStatusSnapshot
} from '#shared/project/source-control/multi-repo-source-control-types'

/** What the next read must cover. */
export type NestedRepoReads = {
  /** The whole folder; `automatic` leaves out repositories over the status limit. */
  folder: 'automatic' | 'all' | null
  changedRoots: Set<string>
  /** Repositories whose HEAD or index moved, which the file watch leaves out. */
  movedGitState: boolean
}

export function noNestedRepoReads(): NestedRepoReads {
  return { folder: null, changedRoots: new Set(), movedGitState: false }
}

/** The repositories the changed files are in; null when a change is outside all of them. */
export function repositoriesHoldingChanges(
  changes: readonly FsChangedPayload[],
  repositories: readonly MultiRepoRepositoryStatus[]
): Set<string> | null {
  const known = repositories.map(({ rootPath }) => ({
    rootPath,
    holds: createNormalizedPathInsideOrEqualMatcher(rootPath)
  }))
  const roots = new Set<string>()
  for (const event of changes.flatMap((change) => change.events)) {
    if (event.kind === 'overflow') {
      return null
    }
    if (event.isDirectory === true) {
      continue
    }
    for (const path of [event.absolutePath, event.oldAbsolutePath]) {
      if (path === undefined) {
        continue
      }
      const normalized = normalizeRuntimePathForComparison(path)
      const holders = known.filter((repo) => repo.holds(normalized))
      if (holders.length === 0) {
        return null
      }
      holders.forEach((repo) => roots.add(repo.rootPath))
    }
  }
  return roots
}

/** Null when there is nothing to read. */
export function selectNestedRepoReads(
  reads: NestedRepoReads,
  shown: MultiRepoWorkspaceStatusSnapshot | null
): MultiRepoStatusSelection | null {
  const statusLimit = DEFAULT_GIT_STATUS_LIMIT
  if (!shown || reads.folder === 'all') {
    return { statusLimit }
  }
  if (reads.folder === 'automatic') {
    return {
      statusLimit,
      skipRootPaths: shown.repositories.filter((r) => r.didHitLimit).map((r) => r.rootPath)
    }
  }
  const onlyRepositories = shown.repositories
    .filter((repo) => !repo.didHitLimit)
    .flatMap(({ rootPath, gitState }) =>
      reads.changedRoots.has(rootPath)
        ? [{ rootPath }]
        : reads.movedGitState
          ? [{ rootPath, unlessGitState: gitState }]
          : []
    )
  return onlyRepositories.length > 0 ? { statusLimit, onlyRepositories } : null
}

function isSameStatus(a: MultiRepoRepositoryStatus, b: MultiRepoRepositoryStatus): boolean {
  // The token covers every porcelain row, so branch.oid, upstream, ahead and behind too.
  return (
    a.statusToken === b.statusToken &&
    a.gitState === b.gitState &&
    a.branch === b.branch &&
    a.memberId === b.memberId &&
    a.error === b.error
  )
}

/** Puts a read into the shown list; an unchanged repository, or a whole unchanged list, stays the same object. */
export function mergeNestedRepoStatus(
  shown: MultiRepoWorkspaceStatusSnapshot | null,
  { onlyRepositories, skipRootPaths }: MultiRepoStatusSelection,
  result: MultiRepoWorkspaceStatusSnapshot
): MultiRepoWorkspaceStatusSnapshot {
  if (!shown) {
    return result
  }
  const shownByRoot = new Map(shown.repositories.map((repo) => [repo.rootPath, repo]))
  const read = new Map(
    result.repositories.map((repo) => {
      const before = shownByRoot.get(repo.rootPath)
      return [repo.rootPath, before && isSameStatus(before, repo) ? before : repo]
    })
  )
  let repositories = [...read.values()]
  if (onlyRepositories || skipRootPaths?.length) {
    const asked = new Map(onlyRepositories?.map((repo) => [repo.rootPath, repo.unlessGitState]))
    // Left out of the answer: unread, still in its git state, or gone.
    const isKept = (rootPath: string): boolean =>
      onlyRepositories
        ? !asked.has(rootPath) || asked.get(rootPath) !== undefined
        : skipRootPaths?.includes(rootPath) === true
    repositories = [
      ...shown.repositories.flatMap(
        (repo) => read.get(repo.rootPath) ?? (isKept(repo.rootPath) ? repo : [])
      ),
      ...repositories.filter((repo) => !shownByRoot.has(repo.rootPath))
    ]
  }
  if (
    repositories.length === shown.repositories.length &&
    repositories.every((repo, index) => repo === shown.repositories[index])
  ) {
    return shown
  }
  return {
    ...result,
    repositories,
    totalChangedFiles: repositories.reduce(
      (sum, repo) => sum + (repo.statusLength ?? repo.changes.length),
      0
    )
  }
}
