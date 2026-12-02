import { realpath } from 'node:fs/promises'
import type { GitWorktreeInfo } from '../../../shared/worktree/types'
import { WorktreeCatalogUnavailableError } from '../../../shared/worktree/catalog/worktree-catalog-availability'
import { waitForPromiseWithSignal } from '../../../shared/concurrency/abort-signal-reason'
import { isUnavailablePathError } from '../../filesystem/path-availability-watch'
import {
  isNotGitRepositoryError,
  type GitWorktreeExecOptions
} from '../../git/worktrees/worktree-operation-options'
import { areWorktreePathsEqual } from '../../git/worktrees/catalog/worktree-path-comparison'
import { listVisibleWorktreeGraphSharedStrict } from '../../git/worktrees/catalog/worktree-scan-cache'
import { annotateSparseCheckoutStatus } from '../../git/worktrees/catalog/worktree-listing'

// An unmounted volume can expose an empty mount directory without Git metadata.
export function isUnavailableWorktreeCatalogRoot(error: unknown): boolean {
  return (
    error instanceof WorktreeCatalogUnavailableError ||
    isUnavailablePathError(error) ||
    isNotGitRepositoryError(error)
  )
}

export async function listRegisteredWorktreeCatalog(
  repoPath: string,
  options: GitWorktreeExecOptions = {}
): Promise<GitWorktreeInfo[]> {
  const rows = await listVisibleWorktreeGraphSharedStrict(repoPath, options)
  if (
    rows.length > 0 &&
    !rows.some((row) => !row.prunable && areWorktreePathsEqual(row.path, repoPath)) &&
    !(await catalogContainsCanonicalCheckout(repoPath, rows, options.signal))
  ) {
    // Git discovers ancestor repositories when an empty mount directory overlays the expected root.
    throw new WorktreeCatalogUnavailableError(
      `Git could not confirm the registered repository at ${repoPath}.`
    )
  }
  return annotateSparseCheckoutStatus(repoPath, rows, options)
}

async function catalogContainsCanonicalCheckout(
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
  if (
    !canonical ||
    rows.some((row) => !row.prunable && areWorktreePathsEqual(row.path, canonical))
  ) {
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
