import type { FsChangedPayload } from '#shared/file-watch/filesystem-change-event'
import {
  createNormalizedPathInsideOrEqualMatcher,
  normalizeRuntimePathForComparison,
  relativePathInsideRoot
} from '#shared/file-access/cross-platform-path'
import { DEFAULT_GIT_STATUS_LIMIT } from '#shared/git/status/git-status-limit'
import type {
  MultiRepoRepositoryStatus,
  MultiRepoStatusSelection,
  MultiRepoWorkspaceStatusSnapshot
} from '#shared/project/source-control/multi-repo-source-control-types'
import { joinPath } from '@/lib/path'

/** How far below the folder discovery looks for repositories. */
const DISCOVERY_DEPTH = 2
/** One folder read costs less than probing more folders than this. */
const MAX_NEW_ROOTS = 64

/** What the next read must cover. */
export type NestedRepoReads = {
  /** The whole folder; `automatic` leaves out repositories over the status limit. */
  folder: 'automatic' | 'all' | null
  /** Known repositories, and folders that may have become one. */
  changedRoots: Set<string>
  /** Repositories whose HEAD or index moved, which the file watch leaves out. */
  movedGitState: boolean
}

export function noNestedRepoReads(): NestedRepoReads {
  return { folder: null, changedRoots: new Set(), movedGitState: false }
}

/** An `all` read already asked for stays one. */
export function askForFolderRead(reads: NestedRepoReads): void {
  reads.folder ??= 'automatic'
}

/** The folders holding a path that discovery would probe, spelled as discovery spells them. */
function possibleRootsHolding(workspaceRoot: string, path: string): string[] {
  const relativePath = relativePathInsideRoot(workspaceRoot, path)
  if (relativePath === null) {
    return []
  }
  const folders = relativePath.split('/').slice(0, -1).slice(0, DISCOVERY_DEPTH)
  return [
    workspaceRoot,
    ...folders.map((_, index) => joinPath(workspaceRoot, folders.slice(0, index + 1).join('/')))
  ]
}

/** The repositories the changed files are in, or else the folders that may be new ones; null when only a folder read can tell. */
export function rootsHoldingChanges(
  changes: readonly FsChangedPayload[],
  shown: MultiRepoWorkspaceStatusSnapshot | null
): Set<string> | null {
  if (!shown) {
    return null
  }
  const known = shown.repositories.map(({ rootPath }) => ({
    rootPath,
    normalizedRoot: normalizeRuntimePathForComparison(rootPath),
    holds: createNormalizedPathInsideOrEqualMatcher(rootPath)
  }))
  const roots = new Set<string>()
  for (const event of changes.flatMap((change) => change.events)) {
    if (event.kind === 'overflow') {
      return null
    }
    if (event.isDirectory === true) {
      // A renamed repository shows only as its new folder.
      if (event.kind === 'create') {
        const normalized = normalizeRuntimePathForComparison(event.absolutePath)
        if (!known.some((repo) => repo.holds(normalized))) {
          possibleRootsHolding(shown.workspaceRoot, joinPath(event.absolutePath, '.git')).forEach(
            (root) => roots.add(root)
          )
        }
      }
      continue
    }
    for (const path of [event.absolutePath, event.oldAbsolutePath]) {
      if (path === undefined) {
        continue
      }
      const normalized = normalizeRuntimePathForComparison(path)
      const holders = known.filter((repo) => repo.holds(normalized))
      holders.forEach((repo) => roots.add(repo.rootPath))
      if (holders.length > 0) {
        continue
      }
      possibleRootsHolding(shown.workspaceRoot, path).forEach((root) => roots.add(root))
      if (event.kind === 'delete') {
        // A deleted parent folder can be the only event its repositories get.
        const held = createNormalizedPathInsideOrEqualMatcher(path)
        known
          .filter((repo) => held(repo.normalizedRoot))
          .forEach((repo) => roots.add(repo.rootPath))
      }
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
  const knownRoots = new Set(shown.repositories.map((repo) => repo.rootPath))
  const newRoots = [...reads.changedRoots].filter((rootPath) => !knownRoots.has(rootPath))
  if (reads.folder === 'automatic' || newRoots.length > MAX_NEW_ROOTS) {
    return {
      statusLimit,
      skipRootPaths: shown.repositories.filter((r) => r.didHitLimit).map((r) => r.rootPath)
    }
  }
  const knownReads = shown.repositories
    .filter((repo) => !repo.didHitLimit)
    .flatMap(({ rootPath, gitState }) =>
      reads.changedRoots.has(rootPath)
        ? [{ rootPath }]
        : reads.movedGitState
          ? [{ rootPath, unlessGitState: gitState }]
          : []
    )
  // Known repositories first: the discovery limit cuts new ones.
  const onlyRepositories = [...knownReads, ...newRoots.map((rootPath) => ({ rootPath }))]
  const named = new Set(knownReads.map((repo) => repo.rootPath))
  const unnamedCount = shown.repositories.filter(
    (repo) => !repo.memberId && !named.has(repo.rootPath)
  ).length
  return onlyRepositories.length > 0 ? { statusLimit, onlyRepositories, unnamedCount } : null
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
    const asked = new Set(onlyRepositories?.map((repo) => repo.rootPath))
    // Left out of the answer: unread, still in its git state, or gone.
    const isKept = (rootPath: string): boolean =>
      onlyRepositories
        ? !asked.has(rootPath) || result.unchangedRootPaths?.includes(rootPath) === true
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
