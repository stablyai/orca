import { isRecordedCheckout, registeredRemovalCheckout } from './worktree-removal-leftover'
import type { WorktreeRemovalFailure, WorktreeRemovalRecord } from './worktree-removal-records'
import { worktreeCheckoutExists } from './worktree-removal-table'

/** Keep retryable state only for moved-aside trash, already-gone folders, or still-registered checkouts; never record an unregistered delete of the original path. */
export async function failureLeftByGit(
  record: WorktreeRemovalRecord,
  error: unknown
): Promise<WorktreeRemovalFailure | undefined> {
  const message = error instanceof Error ? error.message : String(error)
  const failure = {
    message: message.replace(
      /(?:, then| and) delete again\.$/,
      () =>
        `, then retry deletion. If you removed the folder at ${record.worktreePath} yourself, retry deletion to finish cleanup.`
    ),
    failedAt: Date.now()
  }
  if (record.trashPath) {
    return failure
  }
  if (!(await worktreeCheckoutExists(record.worktreePath))) {
    return failure
  }
  try {
    const registered = await registeredRemovalCheckout(record)
    if (registered) {
      return isRecordedCheckout(registered, record) ? { ...failure, message } : undefined
    }
    return undefined
  } catch (error) {
    console.warn(`[worktrees] could not inspect failed removal of ${record.worktreePath}`, error)
    return undefined
  }
}
