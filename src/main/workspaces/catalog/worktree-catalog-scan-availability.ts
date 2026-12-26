import { realpath } from 'node:fs/promises'
import type { GitWorktreeInfo } from '../../../shared/worktree/types'
import { WorktreeCatalogUnavailableError } from '../../../shared/worktree/catalog/worktree-catalog-availability'
import {
  throwIfSignalAborted,
  waitForPromiseWithSignal
} from '../../../shared/concurrency/abort-signal-reason'
import { toWslExecutionSpace } from '../../../shared/file-access/wsl-paths'
import { readGitCommandFailureText } from '../../../shared/git/commands/git-command-failure-text'
import { isUnavailablePathError } from '../../filesystem/path-availability-watch'
import { gitExecFileAsync } from '../../git/command-runner/git-exec-file'
import {
  gitExecOptions,
  isNotGitRepositoryError,
  type GitWorktreeExecOptions
} from '../../git/worktrees/worktree-operation-options'
import {
  areWorktreePathsEqual,
  isWorktreePathDescendant,
  resolveRevParsePath,
  translateWorktreePath
} from '../../git/worktrees/catalog/worktree-path-comparison'
import { listVisibleWorktreeGraphSharedStrict } from '../../git/worktrees/catalog/worktree-scan-cache'
import {
  annotateSparseCheckoutStatus,
  listWorktreesStrict
} from '../../git/worktrees/catalog/worktree-listing'
import { isStrictBareRepositoryRefusal } from '../../../shared/git/commands/strict-bare-repository'

export const UNAVAILABLE_ROOT_BACKOFF_BASE_MS = 60_000
export const MAX_UNAVAILABLE_ROOT_BACKOFF_MS = 15 * 60_000
export const MAX_UNAVAILABLE_ROOT_BACKOFF_EXPONENT = 4

export function computeUnavailableRootBackoffMs(consecutiveFailures: number): number {
  const exponent = Math.min(
    Math.max(0, consecutiveFailures - 1),
    MAX_UNAVAILABLE_ROOT_BACKOFF_EXPONENT
  )
  return Math.min(MAX_UNAVAILABLE_ROOT_BACKOFF_MS, UNAVAILABLE_ROOT_BACKOFF_BASE_MS * 2 ** exponent)
}

// An unmounted volume can expose an empty mount directory without Git metadata.
export function isUnavailableWorktreeCatalogRoot(error: unknown): boolean {
  return (
    error instanceof WorktreeCatalogUnavailableError ||
    isUnavailablePathError(error) ||
    isNotGitRepositoryError(error) ||
    /^fatal: gitfile does not point to a valid repository:/im.test(readGitCommandFailureText(error))
  )
}

export async function listRegisteredWorktreeCatalog(
  repoPath: string,
  options: GitWorktreeExecOptions = {},
  fresh = false
): Promise<GitWorktreeInfo[]> {
  return annotateSparseCheckoutStatus(
    repoPath,
    await listRegisteredWorktreeGraph(repoPath, { ...options, keepDistrosStopped: true }, fresh),
    options
  )
}

/** The verified registrations alone, without a sparse-checkout probe per worktree. */
export async function listRegisteredWorktreeGraph(
  repoPath: string,
  options: GitWorktreeExecOptions = {},
  fresh = false
): Promise<GitWorktreeInfo[]> {
  let rows: GitWorktreeInfo[]
  try {
    rows = await (fresh ? listWorktreesStrict : listVisibleWorktreeGraphSharedStrict)(
      repoPath,
      options
    )
  } catch (error) {
    if (!isStrictBareRepositoryRefusal(error)) {
      throw error
    }
    throw new WorktreeCatalogUnavailableError(
      `Git refused to inspect the registered bare repository because safe.bareRepository is explicit. Adjust safe.bareRepository to permit this scan, then retry. Registered repository path: ${repoPath}.`,
      { cause: error }
    )
  }
  if (
    rows.length > 0 &&
    !rows.some((row) => rowProvesRegisteredRoot(row, repoPath)) &&
    !(await catalogProvesCanonicalRoot(repoPath, rows, options.signal)) &&
    !(await catalogProvesExternalBareStore(repoPath, rows, options))
  ) {
    // Git discovers ancestor repositories when an empty mount directory overlays the expected root.
    throw new WorktreeCatalogUnavailableError(
      `Git could not confirm the registered repository at ${repoPath}.`
    )
  }
  return rows
}

async function catalogProvesExternalBareStore(
  repoPath: string,
  rows: readonly GitWorktreeInfo[],
  options: GitWorktreeExecOptions
): Promise<boolean> {
  const bareStore = rows.find((row) => row.isBare && !row.prunable)
  // A live store can still list checkouts on offline drives; publishing them would let consumers prune them.
  if (!bareStore || rows.some((row) => row.prunable)) {
    return false
  }
  try {
    // Resolve only the registered folder's .git entry so Git cannot discover an ancestor repo.
    const { stdout } = await gitExecFileAsync(
      ['rev-parse', '--resolve-git-dir', '.git'],
      gitExecOptions(repoPath, options)
    )
    const target = resolveRevParsePath(toWslExecutionSpace(repoPath), stdout.replace(/\r?\n$/, ''))
    const hostTarget = translateWorktreePath(target, repoPath, options)
    if (areWorktreePathsEqual(hostTarget, bareStore.path)) {
      return true
    }
    const [resolvedTarget, resolvedStore] = await waitForPromiseWithSignal(
      Promise.all([realpath(hostTarget), realpath(bareStore.path)]),
      options.signal
    )
    return areWorktreePathsEqual(resolvedTarget, resolvedStore)
  } catch {
    throwIfSignalAborted(options.signal)
    return false
  }
}

// Bare-store layouts register the project root or its worktrees folder (#56444): a live bare store
// or unlocked live worktree inside the root proves it is not an empty mount. Locked rows skip Git's
// prune check.
function rowProvesRegisteredRoot(row: GitWorktreeInfo, root: string): boolean {
  if (row.prunable) {
    return false
  }
  if (areWorktreePathsEqual(row.path, root)) {
    return true
  }
  return (row.isBare || !row.locked) && isWorktreePathDescendant(row.path, root)
}

async function catalogProvesCanonicalRoot(
  repoPath: string,
  rows: readonly GitWorktreeInfo[],
  signal?: AbortSignal
): Promise<boolean> {
  const readPath = (path: string): Promise<string | null> =>
    waitForPromiseWithSignal(
      realpath(path).catch(() => null),
      signal
    )
  const canonical = await readPath(repoPath)
  if (!canonical || rows.some((row) => rowProvesRegisteredRoot(row, canonical))) {
    return canonical !== null
  }
  if (process.platform === 'darwin') {
    const fold = (path: string): string => path.normalize('NFC').toLowerCase()
    // Matching spellings only narrow candidates. The filesystem must still prove the alias.
    const folded = fold(canonical)
    for (const row of rows) {
      if (!row.prunable && fold(row.path) === folded && (await readPath(row.path)) === canonical) {
        return true
      }
    }
  }
  return false
}
