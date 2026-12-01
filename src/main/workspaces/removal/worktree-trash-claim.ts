import { toHostRemovalPath } from '../../filesystem/host-tree-removal'
import type { WorktreeRemovalRecord, WorktreeTrashIdentity } from './worktree-removal-records'
import {
  failedWorktreeRemovals,
  hasWorktreeRemovalRecordsDirectory,
  pendingWorktreeRemovals,
  persistWorktreeRemovalRecords,
  recordedWorktreeRemovals,
  writeDurableWorktreeRemovalCandidate
} from './worktree-removal-table'
import { adjustOwnedTrashPath, adjustProtectedTrashPath } from './worktree-trash-ownership-index'
import { protectedRollbackPaths } from './worktree-trash-rename'

export class WorktreeTrashClaimError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options)
    this.name = 'WorktreeTrashClaimError'
  }
}

function normalizeTrashIdentity(
  identity: WorktreeTrashIdentity | undefined
): WorktreeTrashIdentity | undefined {
  if (!identity) {
    return undefined
  }
  const normalized: WorktreeTrashIdentity = {
    ...(identity.expectedRoot ? { expectedRoot: identity.expectedRoot } : {}),
    ...(identity.expectedMarker ? { expectedMarker: identity.expectedMarker } : {})
  }
  return normalized.expectedRoot || normalized.expectedMarker ? normalized : undefined
}

function sameTrashIdentity(
  a: WorktreeTrashIdentity | undefined,
  b: WorktreeTrashIdentity | undefined
): boolean {
  return a?.expectedRoot === b?.expectedRoot && a?.expectedMarker === b?.expectedMarker
}

/** Durably persist a write-ahead trash claim (path + expected checkout identity) before rename; fail closed on error. */
export function claimWorktreeTrashPath(
  worktreeId: string,
  trashPath: string,
  identity?: WorktreeTrashIdentity
): Promise<void> {
  if (!hasWorktreeRemovalRecordsDirectory()) {
    return Promise.reject(
      new WorktreeTrashClaimError(
        'Could not persist deletion claim. Reopen the workspace and try again.'
      )
    )
  }
  const pending = pendingWorktreeRemovals.get(worktreeId)
  if (!pending || !recordedWorktreeRemovals.has(pending)) {
    return Promise.reject(
      new WorktreeTrashClaimError('Could not persist deletion claim for an unrecorded removal.')
    )
  }
  const normalizedIdentity = normalizeTrashIdentity(identity)
  if (!normalizedIdentity) {
    return Promise.reject(
      new WorktreeTrashClaimError('Could not persist deletion claim without checkout identity.')
    )
  }
  if (
    pending.trashPath === trashPath &&
    sameTrashIdentity(pending.trashIdentity, normalizedIdentity) &&
    !pending.trashProtected
  ) {
    return Promise.resolve()
  }
  return writeDurableWorktreeRemovalCandidate(
    () => {
      const current = pendingWorktreeRemovals.get(worktreeId)
      if (!current || current !== pending) {
        throw new WorktreeTrashClaimError(
          'Could not persist deletion claim: removal is no longer pending.'
        )
      }
      const candidate: WorktreeRemovalRecord = {
        ...current,
        trashPath,
        trashIdentity: normalizedIdentity
      }
      delete candidate.trashProtected
      return candidate
    },
    () => {
      if (pending.trashProtected) {
        adjustProtectedTrashPath(pending.trashPath, -1)
      }
      if (pending.trashPath !== trashPath) {
        adjustOwnedTrashPath(pending.trashPath, -1)
        pending.trashPath = trashPath
        adjustOwnedTrashPath(trashPath, 1)
      }
      pending.trashIdentity = normalizedIdentity
      delete pending.trashProtected
    }
  ).catch((error: unknown) => {
    if (error instanceof WorktreeTrashClaimError) {
      throw error
    }
    throw new WorktreeTrashClaimError(
      'Could not persist deletion claim before moving workspace to trash. The workspace is still on disk.',
      { cause: error }
    )
  })
}

/** Drop a pre-rename trash claim when no sibling was left behind. */
export async function clearWorktreeTrashPath(worktreeId: string, trashPath: string): Promise<void> {
  const pending = pendingWorktreeRemovals.get(worktreeId)
  if (!pending || pending.trashPath !== trashPath) {
    return
  }
  if (pending.trashProtected) {
    adjustProtectedTrashPath(trashPath, -1)
  }
  adjustOwnedTrashPath(trashPath, -1)
  delete pending.trashPath
  delete pending.trashIdentity
  delete pending.trashProtected
  await persistWorktreeRemovalRecords()
}

/** Durably mark a recorded trash path protected so neither recovery nor sweep ever deletes it automatically. */
export async function protectWorktreeTrashPath(
  worktreeId: string,
  trashPath: string,
  fallbackRecord?: WorktreeRemovalRecord
): Promise<void> {
  protectedRollbackPaths.add(toHostRemovalPath(trashPath))
  const pending = pendingWorktreeRemovals.get(worktreeId)
  const failed = failedWorktreeRemovals.get(worktreeId)
  const target = pending ?? failed ?? fallbackRecord
  if (!target) {
    return
  }
  const protectedFailure = target.failure ?? {
    message: `Protected worktree trash at ${trashPath} requires manual inspection.`,
    failedAt: Date.now()
  }
  const alreadyProtected =
    target.trashProtected === true && target.trashPath === trashPath && target.failure !== undefined
  if (pending) {
    const wasProtectedAtPath = pending.trashProtected === true && pending.trashPath === trashPath
    if (pending.trashProtected && pending.trashPath !== trashPath) {
      adjustProtectedTrashPath(pending.trashPath, -1)
    }
    if (pending.trashPath !== trashPath) {
      adjustOwnedTrashPath(pending.trashPath, -1)
      pending.trashPath = trashPath
      adjustOwnedTrashPath(trashPath, 1)
    }
    if (!wasProtectedAtPath) {
      adjustProtectedTrashPath(trashPath, 1)
    }
    pending.trashProtected = true
    pending.failure = protectedFailure
  } else if (failed) {
    if (!alreadyProtected) {
      failedWorktreeRemovals.set(worktreeId, {
        ...failed,
        trashPath,
        trashProtected: true,
        failure: protectedFailure
      })
    }
  } else {
    target.trashPath = trashPath
    target.trashProtected = true
    target.failure = protectedFailure
  }
  if (!hasWorktreeRemovalRecordsDirectory() || alreadyProtected) {
    return
  }
  // Always persist `failure` alongside `trashProtected` so older versions load it as failed and never auto-delete.
  await writeDurableWorktreeRemovalCandidate(() => ({
    ...target,
    trashPath,
    trashProtected: true,
    failure: protectedFailure
  }))
}

export function createWorktreeTrashClaim(worktreeId: string) {
  let trashed = false
  return {
    onTrashed: async (_trashPath: string) => {
      trashed = true
    },
    onBeforeRename: (trashPath: string, identity: WorktreeTrashIdentity) =>
      claimWorktreeTrashPath(worktreeId, trashPath, identity),
    onRenameFailed: (trashPath: string) => clearWorktreeTrashPath(worktreeId, trashPath),
    onRollbackFailed: (trashPath: string) => protectWorktreeTrashPath(worktreeId, trashPath),
    wasTrashed: () => trashed
  }
}
