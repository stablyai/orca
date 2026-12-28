import { lstat } from 'node:fs/promises'
import { FinderCleanupIdentityRefusal } from '../../filesystem/host-tree-removal'
import {
  CheckoutIdentityRefusal,
  isFinderInspectionFailure,
  isRecordedCheckout,
  isProvenOrphanLeftover,
  isUnregisteredRemovalLeftover,
  recordedAdminPath,
  registeredRemovalCheckout
} from './worktree-removal-leftover'
import {
  readCheckoutMarkerIdentity,
  readCheckoutMarkerState,
  readCheckoutRootState
} from './worktree-removal-gitdir-identity'
import type { WorktreeRemovalFailure, WorktreeRemovalRecord } from './worktree-removal-records'
import { worktreeCheckoutExists } from './worktree-removal-table'
import { errorMessage } from '../../../shared/errors/error-message'

/** Keep retryable state for moved-aside trash, already-gone folders, still-registered checkouts, and unregistered leftovers left by Git. */
export async function failureLeftByGit(
  record: WorktreeRemovalRecord,
  error: unknown,
  recovery?: WorktreeRemovalRecord
): Promise<WorktreeRemovalFailure | undefined> {
  const message = errorMessage(error)
  // A retry targets the trash sibling. The original path may already hold another checkout.
  if (record.trashPath) {
    return { message, failedAt: Date.now() }
  }
  const failure = {
    message: message.replace(
      /(?:, then| and) delete again\.$/,
      () =>
        `, then retry deletion. If you removed the folder at ${record.worktreePath} yourself, retry deletion to finish cleanup.`
    ),
    failedAt: Date.now()
  }
  if (error instanceof FinderCleanupIdentityRefusal) {
    return { ...failure, finderIdentityRefused: true }
  }
  if (error instanceof CheckoutIdentityRefusal) {
    return undefined
  }
  if (!(await worktreeCheckoutExists(record.worktreePath))) {
    return failure
  }
  try {
    const registered = await registeredRemovalCheckout(record).catch((cause) => {
      if (!isFinderInspectionFailure(record, cause)) {
        throw cause
      }
      console.warn('[worktrees] could not check removal registration', cause)
      return null
    })
    if (registered === null) {
      if (recovery) {
        return recovery.failure?.finderIdentityRefused
          ? { ...failure, finderIdentityRefused: true }
          : failure
      }
      if (!record.gitdir) {
        return undefined
      }
    }
    if (registered) {
      return isRecordedCheckout(registered, record) ? { ...failure, message } : undefined
    }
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
    if (marker.kind !== 'file' || !record.gitdir || marker.identity !== record.gitdir) {
      return undefined
    }
    if (registered === null) {
      // A still-registered checkout can be deleted again from its own row.
      if (
        !(await isProvenOrphanLeftover(record.repoPath, record.worktreePath, {
          requireAdminBacklink: true
        })) ||
        (await readCheckoutMarkerIdentity(record.worktreePath)) !== record.gitdir
      ) {
        return failure
      }
      const admin = await lstat(recordedAdminPath(record.worktreePath, record.gitdir)).catch(
        () => null
      )
      return admin?.isDirectory() ? undefined : failure
    }
    return (await isUnregisteredRemovalLeftover(record)) ? failure : undefined
  } catch (inspectError) {
    console.warn(
      `[worktrees] could not inspect failed removal of ${record.worktreePath}`,
      inspectError
    )
    return isFinderInspectionFailure(record, inspectError) ? failure : undefined
  }
}
