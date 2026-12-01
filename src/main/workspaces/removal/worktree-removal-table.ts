import { WorktreeRemovalReservations } from './worktree-removal-reservations'
import { lstat } from 'node:fs/promises'
import { getErrorCode } from '../../git/worktrees/worktree-operation-options'
import {
  areWorktreePathsEqual,
  canonicalWorktreePath
} from '../../git/worktrees/catalog/worktree-path-comparison'
import {
  appendWorktreeRemovalJournal,
  closeWorktreeRemovalJournal,
  resetWorktreeRemovalJournalState,
  writeWorktreeRemovalRecords,
  type WorktreeRemovalJournalOperation,
  type WorktreeRemovalRecord
} from './worktree-removal-records'

const ownedTrashPathRefCounts = new Map<string, number>()

function adjustOwnedTrashPath(trashPath: string | undefined, delta: 1 | -1): void {
  if (!trashPath) {
    return
  }
  const canonical = canonicalWorktreePath(trashPath)
  const next = (ownedTrashPathRefCounts.get(canonical) ?? 0) + delta
  if (next > 0) {
    ownedTrashPathRefCounts.set(canonical, next)
  } else {
    ownedTrashPathRefCounts.delete(canonical)
  }
}

function trackRecordTrashOwnership(
  previous: WorktreeRemovalRecord | undefined,
  next: WorktreeRemovalRecord | undefined
): void {
  if (previous?.trashPath === next?.trashPath) {
    return
  }
  adjustOwnedTrashPath(previous?.trashPath, -1)
  adjustOwnedTrashPath(next?.trashPath, 1)
}

class IndexedFailedWorktreeRemovals extends Map<string, WorktreeRemovalRecord> {
  override set(id: string, record: WorktreeRemovalRecord): this {
    const previous = this.get(id)
    super.set(id, record)
    trackRecordTrashOwnership(previous, record)
    return this
  }

  override delete(id: string): boolean {
    const previous = this.get(id)
    if (!previous) {
      return false
    }
    const deleted = super.delete(id)
    if (deleted) {
      trackRecordTrashOwnership(previous, undefined)
    }
    return deleted
  }

  override clear(): void {
    const existing = [...this.values()]
    super.clear()
    for (const record of existing) {
      trackRecordTrashOwnership(record, undefined)
    }
  }
}

export const pendingWorktreeRemovals = new WorktreeRemovalReservations(trackRecordTrashOwnership)
export const recordedWorktreeRemovals = new WeakSet<WorktreeRemovalRecord>()
// Failed leftovers stay visible until gone/replaced or their repo is removed; never retry without a request.
export const failedWorktreeRemovals: Map<string, WorktreeRemovalRecord> =
  new IndexedFailedWorktreeRemovals()
// In-flight listings retain completed records only until their stale Git read is projected.
export const finishedWorktreeRemovals = new WeakSet<WorktreeRemovalRecord>()
let recordsDirectory: string | null = null
const dirtyWorktreeIds = new Set<string>()
let fullSnapshotRequested = false
let pendingPersist: { started: boolean; promise: Promise<void> } | null = null
const claimedTrashPaths = new Set<string>()

export function setWorktreeRemovalRecordsDirectory(directory: string | null): void {
  recordsDirectory = directory
  dirtyWorktreeIds.clear()
  fullSnapshotRequested = false
  pendingPersist = null
  if (directory) {
    resetWorktreeRemovalJournalState(directory)
  }
}

export function closeWorktreeRemovalRecords(): Promise<void> {
  const directory = recordsDirectory
  const hasPendingChanges = dirtyWorktreeIds.size > 0 || fullSnapshotRequested
  recordsDirectory = null
  dirtyWorktreeIds.clear()
  fullSnapshotRequested = false
  pendingPersist = null
  return directory
    ? closeWorktreeRemovalJournal(directory, journalRecords, hasPendingChanges)
    : Promise.resolve()
}

export function persistWorktreeRemovalRecords(changedIds?: Iterable<string>): Promise<void> {
  if (!recordsDirectory) {
    return Promise.resolve()
  }
  if (changedIds === undefined) {
    fullSnapshotRequested = true
    dirtyWorktreeIds.clear()
  } else if (!fullSnapshotRequested) {
    let added = false
    for (const id of changedIds) {
      dirtyWorktreeIds.add(id)
      added = true
    }
    if (!added) {
      return Promise.resolve()
    }
  }
  return flushWorktreeRemovalJournal(recordsDirectory)
}

function journalOperationForId(worktreeId: string): WorktreeRemovalJournalOperation {
  const pending = pendingWorktreeRemovals.get(worktreeId)
  if (pending && recordedWorktreeRemovals.has(pending)) {
    return { op: 'upsert', record: { ...pending } }
  }
  const failed = failedWorktreeRemovals.get(worktreeId)
  if (failed) {
    return { op: 'upsert', record: { ...failed } }
  }
  return { op: 'delete', worktreeId }
}

function liveJournalRecordCount(): number {
  return failedWorktreeRemovals.size + pendingWorktreeRemovals.size
}

function flushWorktreeRemovalJournal(directory: string): Promise<void> {
  if (!fullSnapshotRequested && dirtyWorktreeIds.size === 0) {
    return Promise.resolve()
  }
  if (pendingPersist && !pendingPersist.started) {
    return pendingPersist.promise
  }
  const entry = { started: false, promise: Promise.resolve() }
  let batchFullSnapshot = false
  let batchIds: string[] = []
  const run = (): Promise<void> =>
    fullSnapshotRequested
      ? writeWorktreeRemovalRecords(directory, () => {
          entry.started = true
          if (!fullSnapshotRequested && dirtyWorktreeIds.size === 0) {
            return null
          }
          batchFullSnapshot = true
          fullSnapshotRequested = false
          dirtyWorktreeIds.clear()
          return journalRecords()
        })
      : appendWorktreeRemovalJournal(
          directory,
          () => {
            entry.started = true
            if (fullSnapshotRequested || dirtyWorktreeIds.size === 0) {
              return null
            }
            batchIds = [...dirtyWorktreeIds]
            dirtyWorktreeIds.clear()
            return batchIds.map(journalOperationForId)
          },
          undefined,
          { liveCount: liveJournalRecordCount, records: journalRecords }
        )

  const promise = run()
    .then(() => {
      if (recordsDirectory === directory && (fullSnapshotRequested || dirtyWorktreeIds.size > 0)) {
        if (pendingPersist?.promise === promise) {
          pendingPersist = null
        }
        return flushWorktreeRemovalJournal(directory)
      }
      return undefined
    })
    .catch((error: unknown) => {
      if (recordsDirectory === directory) {
        if (batchFullSnapshot) {
          fullSnapshotRequested = true
        } else {
          for (const id of batchIds) {
            dirtyWorktreeIds.add(id)
          }
        }
      }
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

function journalRecords(candidate?: WorktreeRemovalRecord): WorktreeRemovalRecord[] {
  const records = new Map(failedWorktreeRemovals)
  for (const record of pendingWorktreeRemovals.values()) {
    if (recordedWorktreeRemovals.has(record)) {
      records.set(record.worktreeId, record)
    }
  }
  if (candidate) {
    records.set(candidate.worktreeId, candidate)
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
  return appendWorktreeRemovalJournal(
    recordsDirectory,
    () => [{ op: 'upsert', record: { ...record } }],
    () => {
      recordedWorktreeRemovals.add(record)
      failedWorktreeRemovals.delete(record.worktreeId)
    },
    { liveCount: liveJournalRecordCount, records: journalRecords, requireHealthy: true }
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

/** Live O(1) check: true when any pending or failed removal owns this canonical trash path. */
export function isOwnedWorktreeTrashPath(targetPath: string): boolean {
  return ownedTrashPathRefCounts.has(canonicalWorktreePath(targetPath))
}

/** Claim an unowned trash path for startup sweep; returns null if a removal or sweep already owns it. */
export function tryClaimWorktreeTrashPath(targetPath: string): (() => void) | null {
  const canonical = canonicalWorktreePath(targetPath)
  if (claimedTrashPaths.has(canonical) || ownedTrashPathRefCounts.has(canonical)) {
    return null
  }
  claimedTrashPaths.add(canonical)
  return () => {
    claimedTrashPaths.delete(canonical)
  }
}

/** Record the moved-aside trash path on the active removal before recursive deletion begins. */
export async function recordWorktreeTrashPath(
  worktreeId: string,
  trashPath: string
): Promise<void> {
  const pending = pendingWorktreeRemovals.get(worktreeId)
  if (!pending) {
    return
  }
  if (pending.trashPath !== trashPath) {
    adjustOwnedTrashPath(pending.trashPath, -1)
    pending.trashPath = trashPath
    adjustOwnedTrashPath(trashPath, 1)
  }
  if (recordedWorktreeRemovals.has(pending)) {
    await persistWorktreeRemovalRecords([worktreeId])
  }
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
