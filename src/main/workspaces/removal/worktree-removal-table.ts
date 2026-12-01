import { WorktreeRemovalReservations } from './worktree-removal-reservations'
import { lstat } from 'node:fs/promises'
import { getErrorCode } from '../../git/worktrees/worktree-operation-options'
import { areWorktreePathsEqual } from '../../git/worktrees/catalog/worktree-path-comparison'
import {
  writeWorktreeRemovalRecords,
  worktreeRemovalRecordsFile,
  type WorktreeRemovalRecord
} from './worktree-removal-records'
import { withSidecarSnapshotQueue } from '../../filesystem/sidecar-snapshot-file'
import {
  IndexedFailedWorktreeRemovals,
  trackRecordTrashOwnership
} from './worktree-trash-ownership-index'

export {
  isOwnedWorktreeTrashPath,
  isProtectedWorktreeTrashPath,
  tryClaimWorktreeTrashPath
} from './worktree-trash-ownership-index'

export const pendingWorktreeRemovals = new WorktreeRemovalReservations(trackRecordTrashOwnership)
export const recordedWorktreeRemovals = new WeakSet<WorktreeRemovalRecord>()
// Failed leftovers stay visible until gone/replaced or their repo is removed; never retry without a request.
export const failedWorktreeRemovals: Map<string, WorktreeRemovalRecord> =
  new IndexedFailedWorktreeRemovals()
// In-flight listings retain completed records only until their stale Git read is projected.
export const finishedWorktreeRemovals = new WeakSet<WorktreeRemovalRecord>()
let recordsDirectory: string | null = null
let journalGeneration = 0
let flushedGeneration = 0
let pendingPersist: { started: boolean; promise: Promise<void> } | null = null
type DurableCandidateEntry = {
  buildCandidate: () => WorktreeRemovalRecord
  onCommitted?: () => void
  resolve: () => void
  reject: (error: unknown) => void
}
let pendingDurableBatch: {
  directory: string
  started: boolean
  entries: DurableCandidateEntry[]
} | null = null

export function setWorktreeRemovalRecordsDirectory(directory: string | null): void {
  recordsDirectory = directory
  journalGeneration = 0
  flushedGeneration = 0
  pendingPersist = null
  pendingDurableBatch = null
}

export function closeWorktreeRemovalRecords(): Promise<void> {
  const directory = recordsDirectory
  recordsDirectory = null
  pendingPersist = null
  pendingDurableBatch = null
  return directory
    ? withSidecarSnapshotQueue(worktreeRemovalRecordsFile(directory), async () => {})
    : Promise.resolve()
}

export function persistWorktreeRemovalRecords(): Promise<void> {
  if (!recordsDirectory) {
    return Promise.resolve()
  }
  journalGeneration += 1
  return flushWorktreeRemovalJournal(recordsDirectory, journalGeneration)
}

function flushWorktreeRemovalJournal(directory: string, targetGeneration: number): Promise<void> {
  if (targetGeneration <= flushedGeneration) {
    return Promise.resolve()
  }
  if (pendingPersist && !pendingPersist.started) {
    return pendingPersist.promise
  }
  let capturedGeneration = 0
  const entry = { started: false, promise: Promise.resolve() }
  const promise = writeWorktreeRemovalRecords(
    directory,
    () => {
      entry.started = true
      if (journalGeneration <= flushedGeneration) {
        return null
      }
      capturedGeneration = journalGeneration
      return journalRecords()
    },
    () => {
      flushedGeneration = Math.max(flushedGeneration, capturedGeneration)
    }
  )
    .catch((error: unknown) => {
      console.warn('[worktrees] failed to persist worktree removal records', error)
    })
    .finally(() => {
      if (pendingPersist?.promise === promise) {
        pendingPersist = null
      }
    })
  entry.promise = promise
  pendingPersist = entry
  return promise
}

function journalRecords(
  candidates?: WorktreeRemovalRecord | readonly WorktreeRemovalRecord[]
): WorktreeRemovalRecord[] {
  const records = new Map(failedWorktreeRemovals)
  for (const record of pendingWorktreeRemovals.values()) {
    if (recordedWorktreeRemovals.has(record)) {
      records.set(record.worktreeId, record)
    }
  }
  if (candidates) {
    const list = Array.isArray(candidates) ? candidates : [candidates]
    for (const candidate of list) {
      records.set(candidate.worktreeId, candidate)
    }
  }
  return [...records.values()]
}

/** Commit only this admission; unrelated reservations must never reach a restart's journal. */
export function recordWorktreeRemoval(record: WorktreeRemovalRecord): Promise<void> {
  if (!recordsDirectory) {
    return Promise.reject(
      new Error('Could not start deletion. Reopen the workspace and try again.')
    )
  }
  journalGeneration += 1
  let capturedGeneration = 0
  return writeWorktreeRemovalRecords(
    recordsDirectory,
    () => {
      capturedGeneration = journalGeneration
      return journalRecords(record)
    },
    () => {
      recordedWorktreeRemovals.add(record)
      failedWorktreeRemovals.delete(record.worktreeId)
      flushedGeneration = Math.max(flushedGeneration, capturedGeneration)
    }
  )
}

/** Unreadable counts as present: only a checkout proven gone ends a failed delete. */
export async function worktreeCheckoutExists(worktreePath: string): Promise<boolean> {
  try {
    await lstat(worktreePath)
    return true
  } catch (error) {
    const code = getErrorCode(error)
    return code !== 'ENOENT' && code !== 'ENOTDIR'
  }
}

export function hasPendingWorktreeRemovals(): boolean {
  return pendingWorktreeRemovals.size > 0
}

/** Coalesce concurrent durable candidate writes into one journal snapshot, propagating persistence failures to all waiters. */
export function writeDurableWorktreeRemovalCandidate(
  buildCandidate: () => WorktreeRemovalRecord,
  onCommitted?: () => void
): Promise<void> {
  if (!recordsDirectory) {
    return Promise.reject(
      new Error('Could not persist deletion state. Reopen the workspace and try again.')
    )
  }
  const directory = recordsDirectory
  journalGeneration += 1
  return new Promise<void>((resolve, reject) => {
    const entry: DurableCandidateEntry = { buildCandidate, onCommitted, resolve, reject }
    if (
      pendingDurableBatch &&
      !pendingDurableBatch.started &&
      pendingDurableBatch.directory === directory
    ) {
      pendingDurableBatch.entries.push(entry)
      return
    }
    const batch = { directory, started: false, entries: [entry] }
    pendingDurableBatch = batch
    let capturedGeneration = 0
    let activeEntries: DurableCandidateEntry[] = []
    void writeWorktreeRemovalRecords(
      directory,
      () => {
        batch.started = true
        if (pendingDurableBatch === batch) {
          pendingDurableBatch = null
        }
        const candidates: WorktreeRemovalRecord[] = []
        activeEntries = []
        for (const item of batch.entries) {
          try {
            candidates.push(item.buildCandidate())
            activeEntries.push(item)
          } catch (error) {
            item.reject(error)
          }
        }
        if (candidates.length === 0) {
          return null
        }
        capturedGeneration = journalGeneration
        return journalRecords(candidates)
      },
      () => {
        for (const item of activeEntries) {
          item.onCommitted?.()
        }
        flushedGeneration = Math.max(flushedGeneration, capturedGeneration)
      }
    ).then(
      () => {
        for (const item of activeEntries) {
          item.resolve()
        }
      },
      (error: unknown) => {
        for (const item of activeEntries) {
          item.reject(error)
        }
      }
    )
  })
}

export function hasWorktreeRemovalRecordsDirectory(): boolean {
  return recordsDirectory !== null
}

export function findPendingWorktreeRemovalConflict(
  repoPath: string,
  target: { worktreePath?: string; branch?: string }
): WorktreeRemovalRecord | undefined {
  const branch = target.branch?.replace(/^refs\/heads\//, '')
  for (const removal of [...pendingWorktreeRemovals.values(), ...failedWorktreeRemovals.values()]) {
    if (!areWorktreePathsEqual(removal.repoPath, repoPath)) {
      continue
    }
    if (
      (target.worktreePath && areWorktreePathsEqual(removal.worktreePath, target.worktreePath)) ||
      (branch && removal.branch === branch)
    ) {
      return removal
    }
  }
  return undefined
}

export function assertNoPendingWorktreeRemovalConflict(
  repoPath: string,
  target: { worktreePath?: string; branch?: string }
): void {
  const removal = findPendingWorktreeRemovalConflict(repoPath, target)
  if (removal) {
    throw new Error(
      removal.failure
        ? `Cleanup failed for the workspace at ${removal.worktreePath}. Retry deleting it before reusing its path or branch.`
        : `Orca is still deleting the workspace at ${removal.worktreePath}. Cleanup is pending; try again shortly.`
    )
  }
}
