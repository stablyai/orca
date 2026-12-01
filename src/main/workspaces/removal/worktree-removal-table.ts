import { WorktreeRemovalReservations } from './worktree-removal-reservations'
import { lstat } from 'node:fs/promises'
import { getErrorCode } from '../../git/worktrees/worktree-operation-options'
import {
  areWorktreePathsEqual,
  canonicalWorktreePath
} from '../../git/worktrees/catalog/worktree-path-comparison'
import {
  writeWorktreeRemovalRecords,
  worktreeRemovalRecordsFile,
  type WorktreeRemovalRecord
} from './worktree-removal-records'
import { withSidecarSnapshotQueue } from '../../filesystem/sidecar-snapshot-file'

const ownedTrashPathRefCounts = new Map<string, number>()
const protectedTrashPathRefCounts = new Map<string, number>()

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

function adjustProtectedTrashPath(trashPath: string | undefined, delta: 1 | -1): void {
  if (!trashPath) {
    return
  }
  const canonical = canonicalWorktreePath(trashPath)
  const next = (protectedTrashPathRefCounts.get(canonical) ?? 0) + delta
  if (next > 0) {
    protectedTrashPathRefCounts.set(canonical, next)
  } else {
    protectedTrashPathRefCounts.delete(canonical)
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
    adjustProtectedTrashPath(previous?.trashPath, -1)
    adjustProtectedTrashPath(record.trashPath, 1)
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
      adjustProtectedTrashPath(previous.trashPath, -1)
    }
    return deleted
  }

  override clear(): void {
    const existing = [...this.values()]
    super.clear()
    for (const record of existing) {
      trackRecordTrashOwnership(record, undefined)
      adjustProtectedTrashPath(record.trashPath, -1)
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
let journalGeneration = 0
let flushedGeneration = 0
let pendingPersist: { started: boolean; promise: Promise<void> } | null = null
const claimedTrashPaths = new Set<string>()

export function setWorktreeRemovalRecordsDirectory(directory: string | null): void {
  recordsDirectory = directory
  journalGeneration = 0
  flushedGeneration = 0
  pendingPersist = null
}

export function closeWorktreeRemovalRecords(): Promise<void> {
  const directory = recordsDirectory
  recordsDirectory = null
  pendingPersist = null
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

/** Live O(1) check: true when any pending or failed removal owns this canonical trash path. */
export function isOwnedWorktreeTrashPath(targetPath: string): boolean {
  return ownedTrashPathRefCounts.has(canonicalWorktreePath(targetPath))
}

/** Failed rollback or cleanup records are durable protection against automatic deletion. */
export function isProtectedWorktreeTrashPath(targetPath: string): boolean {
  return protectedTrashPathRefCounts.has(canonicalWorktreePath(targetPath))
}

/** Claim an eligible trash path for startup sweep; concurrent sweeps cannot remove it twice. */
export function tryClaimWorktreeTrashPath(targetPath: string): (() => void) | null {
  const canonical = canonicalWorktreePath(targetPath)
  if (claimedTrashPaths.has(canonical)) {
    return null
  }
  claimedTrashPaths.add(canonical)
  return () => {
    claimedTrashPaths.delete(canonical)
  }
}

async function setWorktreeTrashPath(worktreeId: string, trashPath: string): Promise<void> {
  const pending = pendingWorktreeRemovals.get(worktreeId)
  if (!pending) {
    return
  }
  if (pending.trashPath !== trashPath) {
    adjustOwnedTrashPath(pending.trashPath, -1)
    pending.trashPath = trashPath
    adjustOwnedTrashPath(trashPath, 1)
  }
  await persistWorktreeRemovalRecords()
}

/** Persist a trash path before its sibling name can be created. */
export function claimWorktreeTrashPath(worktreeId: string, trashPath: string): Promise<void> {
  return setWorktreeTrashPath(worktreeId, trashPath)
}

/** Record the moved-aside trash path on the active removal before recursive deletion begins. */
export function recordWorktreeTrashPath(worktreeId: string, trashPath: string): Promise<void> {
  return setWorktreeTrashPath(worktreeId, trashPath)
}

/** Drop a pre-rename trash claim when no sibling was created. */
export async function clearWorktreeTrashPath(worktreeId: string, trashPath: string): Promise<void> {
  const pending = pendingWorktreeRemovals.get(worktreeId)
  if (!pending || pending.trashPath !== trashPath) {
    return
  }
  adjustOwnedTrashPath(trashPath, -1)
  delete pending.trashPath
  await persistWorktreeRemovalRecords()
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
