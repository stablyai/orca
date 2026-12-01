import { isRecordedCheckout, registeredRemovalCheckout } from './worktree-removal-leftover'
import type { WorktreeRemovalFailure, WorktreeRemovalRecord } from './worktree-removal-records'
import { worktreeCheckoutExists } from './worktree-removal-table'

export class PreRenameTrashClaimInterruptedError extends Error {
  constructor(worktreePath: string) {
    super(
      `Removal of ${worktreePath} was interrupted before moving the workspace to trash. The workspace is still on disk; retry deletion if you still want to remove it.`
    )
    this.name = 'PreRenameTrashClaimInterruptedError'
  }
}

/** Keep retryable state only for moved-aside trash, already-gone folders, or still-registered checkouts; never record an unregistered delete of the original path. */
export async function failureLeftByGit(
  record: WorktreeRemovalRecord,
  error: unknown
): Promise<WorktreeRemovalFailure | undefined> {
  const effectiveRecord: WorktreeRemovalRecord =
    error instanceof PreRenameTrashClaimInterruptedError
      ? { ...record, trashPath: undefined, trashIdentity: undefined }
      : record
  const message = error instanceof Error ? error.message : String(error)
  const failure = {
    message: message.replace(
      /(?:, then| and) delete again\.$/,
      () =>
        `, then retry deletion. If you removed the folder at ${effectiveRecord.worktreePath} yourself, retry deletion to finish cleanup.`
    ),
    failedAt: Date.now()
  }
  if (effectiveRecord.trashPath) {
    return failure
  }
  if (!(await worktreeCheckoutExists(effectiveRecord.worktreePath))) {
    return failure
  }
  try {
    const registered = await registeredRemovalCheckout(effectiveRecord)
    if (registered) {
      return isRecordedCheckout(registered, effectiveRecord) ? { ...failure, message } : undefined
    }
    return undefined
  } catch (error) {
    console.warn(
      `[worktrees] could not inspect failed removal of ${effectiveRecord.worktreePath}`,
      error
    )
    return undefined
  }
}
