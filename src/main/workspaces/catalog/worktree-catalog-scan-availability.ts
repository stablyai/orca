import { realpath } from 'node:fs/promises'
import type { GitWorktreeInfo } from '../../../shared/worktree/types'
import { WorktreeCatalogUnavailableError } from '../../../shared/worktree/catalog/worktree-catalog-availability'
import {
  throwIfSignalAborted,
  waitForPromiseWithSignal
} from '../../../shared/concurrency/abort-signal-reason'
import { isWslUncPath, toWslExecutionSpace } from '../../../shared/file-access/wsl-paths'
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
  gitListingDrivePathSpelling,
  isWorktreePathDescendant,
  resolveRevParsePath,
  translateWorktreePath
} from '../../git/worktrees/catalog/worktree-path-comparison'
import { listVisibleWorktreeGraphSharedStrict } from '../../git/worktrees/catalog/worktree-scan-cache'
import { annotateSparseCheckoutStatus } from '../../git/worktrees/catalog/worktree-listing'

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
  options: GitWorktreeExecOptions = {}
): Promise<GitWorktreeInfo[]> {
  const rows = await listVisibleWorktreeGraphSharedStrict(repoPath, options)
  if (rows.length === 0) {
    return annotateSparseCheckoutStatus(repoPath, rows, options)
  }
  let catalogRows = rows
  const hasDirectRootRow = rows.some(
    (row) => !row.prunable && areWorktreePathsEqual(row.path, repoPath)
  )
  if (!hasDirectRootRow) {
    const canonicalRows = await resolveCanonicalRootRows(repoPath, rows, options)
    if (canonicalRows) {
      catalogRows = canonicalRows
    } else if (
      !rows.some((row) => rowProvesRegisteredRoot(row, repoPath)) &&
      !(await catalogProvesExternalBareStore(repoPath, rows, options))
    ) {
      // Git discovers ancestor repositories when an empty mount directory overlays the expected root.
      throw new WorktreeCatalogUnavailableError(
        `Git could not confirm the registered repository at ${repoPath}.`
      )
    }
  }
  return annotateSparseCheckoutStatus(repoPath, catalogRows, options)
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

async function resolveCanonicalRootRows(
  repoPath: string,
  rows: readonly GitWorktreeInfo[],
  options: GitWorktreeExecOptions
): Promise<GitWorktreeInfo[] | null> {
  const readPath = (path: string): Promise<string | null> =>
    waitForPromiseWithSignal(
      realpath(path).catch(() => null),
      options.signal
    )
  const canonical = await readPath(repoPath)
  if (!canonical) {
    return null
  }
  let proved = false
  const directMatchedIndices: number[] = []
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]
    if (!row.prunable && areWorktreePathsEqual(row.path, canonical)) {
      proved = true
      if (!row.isBare) {
        directMatchedIndices.push(i)
      }
    } else if (rowProvesRegisteredRoot(row, canonical)) {
      proved = true
    }
  }
  if (!proved && process.platform === 'darwin') {
    const fold = (path: string): string => path.normalize('NFC').toLowerCase()
    // Matching spellings only narrow candidates. The filesystem must still prove the alias.
    const folded = fold(canonical)
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i]
      if (!row.prunable && fold(row.path) === folded && (await readPath(row.path)) === canonical) {
        proved = true
        if (!row.isBare) {
          directMatchedIndices.push(i)
        }
      }
    }
  }
  if (!proved) {
    return null
  }
  // Keep raw Git paths for WSL repos or when another row (including prunable) already uses repoPath.
  if (
    options.wslDistro ||
    isWslUncPath(repoPath) ||
    rows.some((row) => areWorktreePathsEqual(row.path, repoPath))
  ) {
    return [...rows]
  }
  const targetIndex =
    directMatchedIndices.length === 1
      ? directMatchedIndices[0]
      : directMatchedIndices.find((idx) => rows[idx].isMainWorktree)
  if (targetIndex === undefined) {
    return [...rows]
  }
  const rewritten = [...rows]
  rewritten[targetIndex] = {
    ...rows[targetIndex],
    path: gitListingDrivePathSpelling(repoPath)
  }
  return rewritten
}
