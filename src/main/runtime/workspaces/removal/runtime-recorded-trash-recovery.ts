import { throwIfSignalAborted } from '../../../../shared/concurrency/abort-signal-reason'
import { unconfirmedCheckoutAtPathError } from '../../../../shared/worktree/removal/removal'
import { differentCheckoutAtPathError } from '../../../workspaces/removal/worktree-removal-leftover'
import type { WorktreeRemovalRecord } from '../../../workspaces/removal/worktree-removal-records'
import {
  isProtectedWorktreeTrashPath,
  worktreeCheckoutExists
} from '../../../workspaces/removal/worktree-removal-table'
import {
  clearWorktreeTrashPath,
  protectWorktreeTrashPath
} from '../../../workspaces/removal/worktree-trash-claim'
import {
  removeWorktreeTrashPath,
  verifyCheckoutIdentity
} from '../../../workspaces/removal/worktree-trash'

/** Verify and delete a durably claimed trash path during interrupted removal recovery. */
export async function finishRecordedTrashRemoval(args: {
  record: WorktreeRemovalRecord
  trashPath: string
  acquireWatcherRemoval: (path: string) => Promise<{ finish: (removed: boolean) => Promise<void> }>
  stopSignal: AbortSignal
}): Promise<void> {
  const { record, trashPath, acquireWatcherRemoval, stopSignal } = args
  throwIfSignalAborted(stopSignal)
  if (record.trashProtected || isProtectedWorktreeTrashPath(trashPath)) {
    await protectWorktreeTrashPath(record.worktreeId, trashPath, record)
    throw differentCheckoutAtPathError(record.worktreePath)
  }
  const trashExists = await worktreeCheckoutExists(trashPath)
  throwIfSignalAborted(stopSignal)
  if (!trashExists) {
    if (await worktreeCheckoutExists(record.worktreePath)) {
      // Crash after pre-rename claim but before rename: keep the workspace and its metadata.
      await clearWorktreeTrashPath(record.worktreeId, trashPath)
      delete record.trashPath
      delete record.trashIdentity
      throw new Error(
        `Removal of ${record.worktreePath} was interrupted before moving the workspace to trash. The workspace is still on disk; retry deletion if you still want to remove it.`
      )
    }
    return
  }
  const expectedRoot = record.trashIdentity?.expectedRoot
  const expectedMarker = record.trashIdentity?.expectedMarker ?? record.gitdir
  if (expectedRoot === undefined && expectedMarker === undefined) {
    await protectWorktreeTrashPath(record.worktreeId, trashPath, record)
    throw unconfirmedCheckoutAtPathError(record.worktreePath)
  }
  let verifiedPresent = false
  try {
    verifiedPresent = await verifyCheckoutIdentity(trashPath, record.worktreePath, {
      expectedRoot,
      expectedMarker
    })
  } catch (error) {
    throwIfSignalAborted(stopSignal)
    await protectWorktreeTrashPath(record.worktreeId, trashPath, record)
    throw error
  }
  if (!verifiedPresent) {
    if (await worktreeCheckoutExists(record.worktreePath)) {
      await clearWorktreeTrashPath(record.worktreeId, trashPath)
      delete record.trashPath
      delete record.trashIdentity
      throw new Error(
        `Removal of ${record.worktreePath} was interrupted before moving the workspace to trash. The workspace is still on disk; retry deletion if you still want to remove it.`
      )
    }
    return
  }
  throwIfSignalAborted(stopSignal)
  const gate = await acquireWatcherRemoval(trashPath)
  let removed = false
  try {
    await removeWorktreeTrashPath(trashPath, stopSignal)
    removed = true
  } finally {
    await gate.finish(removed)
  }
}
