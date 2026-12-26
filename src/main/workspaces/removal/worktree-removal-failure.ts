import { FinderCleanupIdentityRefusal } from '../../filesystem/host-tree-removal'
import {
  CheckoutIdentityRefusal,
  isFinderInspectionFailure,
  isRecordedCheckout,
  isUnregisteredRemovalLeftover,
  registeredRemovalCheckout
} from './worktree-removal-leftover'
import { readCheckoutMarkerState, readCheckoutRootState } from './worktree-removal-gitdir-identity'
import type { WorktreeRemovalFailure, WorktreeRemovalRecord } from './worktree-removal-records'
import { worktreeCheckoutExists } from './worktree-removal-table'
import { errorMessage } from '../../../shared/errors/error-message'

/** Keep retryable state for moved-aside trash, already-gone folders, still-registered checkouts, and unregistered leftovers left by Git. */
export async function failureLeftByGit(
  record: WorktreeRemovalRecord,
  error: unknown
): Promise<WorktreeRemovalFailure | undefined> {
  const message = errorMessage(error)
  const failure = {
    message: message.replace(
      /(?:, then| and) delete again\.$/,
      () =>
        `, then retry deletion. If you removed the folder at ${record.worktreePath} yourself, retry deletion to finish cleanup.`
    ),
    failedAt: Date.now()
  }
  if (record.trashPath || error instanceof FinderCleanupIdentityRefusal) {
    return failure
  }
  if (error instanceof CheckoutIdentityRefusal) {
    return undefined
  }
  if (!(await worktreeCheckoutExists(record.worktreePath))) {
    return failure
  }
  let unregistered = false
  try {
    const registered = await registeredRemovalCheckout(record)
    if (registered) {
      return isRecordedCheckout(registered, record) ? { ...failure, message } : undefined
    }
    unregistered = true
    const root = await readCheckoutRootState(record.worktreePath)
    if (root.kind === 'absent') {
      return failure
    }
    if (root.kind !== 'directory') {
      return undefined
    }
    const marker = await readCheckoutMarkerState(record.worktreePath)
    if (marker.kind === 'absent') {
      return failure
    }
    if (
      marker.kind === 'file' &&
      Boolean(record.gitdir) &&
      marker.identity === record.gitdir &&
      (await isUnregisteredRemovalLeftover(record))
    ) {
      return failure
    }
    return undefined
  } catch (inspectError) {
    console.warn(
      `[worktrees] could not inspect failed removal of ${record.worktreePath}`,
      inspectError
    )
    return unregistered && isFinderInspectionFailure(record, inspectError) ? failure : undefined
  }
}
