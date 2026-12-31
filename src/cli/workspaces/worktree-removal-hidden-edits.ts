import { isFolderWorkspaceInstanceId } from '#shared/worktree/id'
import type { WorktreeAtRiskLocalFiles } from '#shared/worktree/removal/at-risk-local-files'
import { DIRTY_WORKTREE_REMOVAL_DETAIL } from '#shared/worktree/removal/removal'
import type { RuntimeClient } from '../runtime/client'
import { RuntimeClientError, RuntimeRpcFailureError } from '../runtime/connection/types'

/**
 * Scans the checkout for local files its removal would discard.
 * The host's removal check trusts `git status`, which omits edits behind skip-worktree or
 * assume-unchanged and ignores files listed in `.gitignore`.
 */
export async function fetchRemovalAtRiskFiles(
  client: RuntimeClient,
  selector: string,
  worktree: { id: string; isMainWorktree?: boolean }
): Promise<WorktreeAtRiskLocalFiles | null> {
  // The host refuses a main checkout itself, and a folder entry has no checkout of its own.
  if (worktree.isMainWorktree || isFolderWorkspaceInstanceId(worktree.id)) {
    return null
  }
  try {
    return (await client.call('git.atRiskLocalFiles', { worktree: selector })).result
  } catch (error) {
    // An older host, or one that cannot scan this checkout, keeps its own checks only.
    if (error instanceof RuntimeRpcFailureError) {
      return null
    }
    throw error
  }
}

export async function refuseRemovalWithHiddenEdits(
  client: RuntimeClient,
  selector: string,
  files: WorktreeAtRiskLocalFiles
): Promise<void> {
  if (files.trackedEdits && (files.complete || (await namesTrackedFile(client, selector, files)))) {
    throw new RuntimeClientError('runtime_error', DIRTY_WORKTREE_REMOVAL_DETAIL)
  }
}

/** An incomplete scan reports tracked edits it could not rule out, listed together with ignored files. */
async function namesTrackedFile(
  client: RuntimeClient,
  selector: string,
  files: WorktreeAtRiskLocalFiles
): Promise<boolean> {
  // Only ignored folders are listed as a folder.
  const paths = (files.paths ?? files.samplePaths).filter((path) => !path.endsWith('/'))
  if (paths.length === 0) {
    return false
  }
  const ignored = new Set(
    (await client.call('git.checkIgnored', { worktree: selector, paths })).result
  )
  return paths.some((path) => !ignored.has(path))
}

export type RemovalIgnoredFiles = {
  /** Ignored names chosen for display, capped; `.env*` first per the host's sort. */
  names: string[]
  /** Ignored names found across the classified paths; above `names.length` means display capped. */
  found: number
  /** All at-risk entries the scan counted, ignored and tracked alike. */
  total: number
  /** Entries classified here; `total` beyond this may hide further ignored files. */
  sampled: number
  /** False when the host's scan hit a cap, so unlisted ignored files may ride along. */
  complete: boolean
}

/** Display cap for named files; beyond it the warning says "and more". */
const IGNORED_NAMES_CAP = 12

/** Names the ignored files removal deletes next with the checkout; they exist nowhere else. */
export async function listRemovalIgnoredFiles(
  client: RuntimeClient,
  selector: string,
  files: WorktreeAtRiskLocalFiles | null
): Promise<RemovalIgnoredFiles> {
  if (!files) {
    return { names: [], found: 0, total: 0, sampled: 0, complete: true }
  }
  if (files.count === 0) {
    // A deadline-exhausted scan counts nothing yet is still a capped scan; keep that visible.
    return { names: [], found: 0, total: 0, sampled: 0, complete: files.complete }
  }
  // Classify the listed set, not the 3-path display sample: tracked edits could consume every
  // sample slot and the ignored files would go unnamed. Host caps this list at 200 paths, so
  // one call fits the checkIgnored RPC's own 2000-path budget.
  const listed = files.paths ?? files.samplePaths
  const directories = listed.filter((path) => path.endsWith('/'))
  const paths = listed.filter((path) => !path.endsWith('/'))
  let ignored: string[] = []
  let classified = paths.length
  if (paths.length > 0) {
    try {
      ignored = (await client.call('git.checkIgnored', { worktree: selector, paths })).result
    } catch (error) {
      // Half-classified results still beat silence; the caller's best-effort net stays for the rest.
      if (error instanceof RuntimeRpcFailureError) {
        return { names: [], found: 0, total: files.count, sampled: 0, complete: false }
      }
      throw error
    }
  }
  const found = [...ignored, ...directories]
  return {
    names: found.slice(0, IGNORED_NAMES_CAP),
    found: found.length,
    total: files.count,
    sampled: classified + directories.length,
    complete: files.complete
  }
}
