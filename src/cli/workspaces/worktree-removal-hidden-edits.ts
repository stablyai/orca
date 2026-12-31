import { isFolderWorkspaceInstanceId } from '#shared/worktree/id'
import type { WorktreeAtRiskLocalFiles } from '#shared/worktree/removal/at-risk-local-files'
import { DIRTY_WORKTREE_REMOVAL_DETAIL } from '#shared/worktree/removal/removal'
import type { RuntimeClient } from '../runtime/client'
import { RuntimeClientError, RuntimeRpcFailureError } from '../runtime/connection/types'

/**
 * Refuses removal when the checkout holds tracked edits hidden from `git status`
 * (skip-worktree or assume-unchanged); otherwise returns the scanned local-only files.
 */
export async function refuseRemovalWithHiddenEdits(
  client: RuntimeClient,
  selector: string,
  worktree: { id: string; isMainWorktree?: boolean }
): Promise<WorktreeAtRiskLocalFiles | null> {
  // The host refuses a main checkout itself, and a folder entry has no checkout of its own.
  if (worktree.isMainWorktree || isFolderWorkspaceInstanceId(worktree.id)) {
    return null
  }
  let files: WorktreeAtRiskLocalFiles
  try {
    files = (await client.call('git.atRiskLocalFiles', { worktree: selector })).result
  } catch (error) {
    // An older host, or one that cannot scan this checkout, keeps its own checks only.
    if (error instanceof RuntimeRpcFailureError) {
      return null
    }
    throw error
  }
  if (files.trackedEdits && (files.complete || (await namesTrackedFile(client, selector, files)))) {
    throw new RuntimeClientError('runtime_error', DIRTY_WORKTREE_REMOVAL_DETAIL)
  }
  return files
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
