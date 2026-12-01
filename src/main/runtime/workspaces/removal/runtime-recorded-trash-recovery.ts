import { throwIfSignalAborted } from '../../../../shared/concurrency/abort-signal-reason'
import { unconfirmedCheckoutAtPathError } from '../../../../shared/worktree/removal/removal'
import { differentCheckoutAtPathError } from '../../../workspaces/removal/worktree-removal-leftover'
import type { WorktreeRemovalRecord } from '../../../workspaces/removal/worktree-removal-records'
import {
  isProtectedWorktreeTrashPath,
  pendingWorktreeRemovals,
  worktreeCheckoutExists
} from '../../../workspaces/removal/worktree-removal-table'
import { protectWorktreeTrashPath } from '../../../workspaces/removal/worktree-trash-claim'
import { adjustOwnedTrashPath } from '../../../workspaces/removal/worktree-trash-ownership-index'
import {
  removeWorktreeTrashPath,
  verifyCheckoutIdentity
} from '../../../workspaces/removal/worktree-trash'

function abortPreRenameCrash(record: WorktreeRemovalRecord, trashPath: string): never {
  // Keep the journal intact until settlement records failure/drops pending so a mid-flight crash still aborts.
  if (record.trashPath === trashPath) {
    if (pendingWorktreeRemovals.get(record.worktreeId) === record) {
      adjustOwnedTrashPath(trashPath, -1)
    }
    delete record.trashPath
    delete record.trashIdentity
  }
  throw new Error(
    `Removal of ${record.worktreePath} was interrupted before moving the workspace to trash. The workspace is still on disk; retry deletion if you still want to remove it.`
  )
}

/** Verify and delete a durably claimed trash path during interrupted removal recovery. */
export async function finishRecordedTrashRemoval(args: {
  record: WorktreeRemovalRecord
  trashPath: string
  acquireWatcherRemoval: (path: string) => Promise<{ finish: (removed: boolean) => Promise<void> }>
  stopSignal: AbortSignal
}): Promise<void> {
  const { record, trashPath, acquireWatcherRemoval, stopSignal } = args
  throwIfSignalAborted(stopSignal)
  const trashExists = await worktreeCheckoutExists(trashPath)
  throwIfSignalAborted(stopSignal)
  if (!trashExists) {
    if (!record.trashProtected && (await worktreeCheckoutExists(record.worktreePath))) {
      abortPreRenameCrash(record, trashPath)
    }
    return
  }
  if (record.trashProtected || isProtectedWorktreeTrashPath(trashPath)) {
    await protectWorktreeTrashPath(record.worktreeId, trashPath, record)
    throw differentCheckoutAtPathError(record.worktreePath)
  }
  const expectedRoot = record.trashIdentity?.expectedRoot
  const expectedMarker = record.trashIdentity?.expectedMarker ?? record.gitdir
  if (expectedRoot === undefined && expectedMarker === undefined) {
    await protectWorktreeTrashPath(record.worktreeId, trashPath, record)
    throw unconfirmedCheckoutAtPathError(record.worktreePath)
  }
  // Acquire watcher teardown BEFORE identity verification so a replacement swapped in during teardown is caught.
  const gate = await acquireWatcherRemoval(trashPath)
  let removed = false
  try {
    throwIfSignalAborted(stopSignal)
    let verifiedPresent = false
    try {
      verifiedPresent = await verifyCheckoutIdentity(trashPath, record.worktreePath, {
        expectedRoot,
        expectedMarker,
        allowDeletedMarkerWhenRootMatches: true
      })
    } catch (error) {
      throwIfSignalAborted(stopSignal)
      await protectWorktreeTrashPath(record.worktreeId, trashPath, record)
      throw error
    }
    if (!verifiedPresent) {
      if (await worktreeCheckoutExists(record.worktreePath)) {
        abortPreRenameCrash(record, trashPath)
      }
      return
    }
    throwIfSignalAborted(stopSignal)
    await removeWorktreeTrashPath(trashPath, stopSignal)
    removed = true
  } finally {
    await gate.finish(removed)
  }
}
