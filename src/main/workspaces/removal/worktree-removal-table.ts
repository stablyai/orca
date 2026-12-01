import { WorktreeRemovalReservations } from './worktree-removal-reservations'
import { lstat } from 'node:fs/promises'
import { getErrorCode } from '../../git/worktrees/worktree-operation-options'
import {
  areWorktreePathsEqual,
  canonicalWorktreePath
} from '../../git/worktrees/catalog/worktree-path-comparison'
import type { WorktreeRemovalRecord } from './worktree-removal-records'
import { WorktreeRemovalCommitQueue } from './worktree-removal-commit-queue'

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
    markTableDirty()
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
      markTableDirty()
    }
    return deleted
  }

  override clear(): void {
    const existing = [...this.values()]
    super.clear()
    for (const record of existing) {
      trackRecordTrashOwnership(record, undefined)
    }
    if (existing.length > 0) {
      markTableDirty()
    }
  }
}

export const recordedWorktreeRemovals = new WeakSet<WorktreeRemovalRecord>()
export const pendingWorktreeRemovals = new WorktreeRemovalReservations((previous, next) => {
  trackRecordTrashOwnership(previous, next)
  if (
    (previous && recordedWorktreeRemovals.has(previous)) ||
    (next && recordedWorktreeRemovals.has(next))
  ) {
    markTableDirty()
  }
})
// Failed leftovers stay visible until gone/replaced or their repo is removed; never retry without a request.
export const failedWorktreeRemovals: Map<string, WorktreeRemovalRecord> =
  new IndexedFailedWorktreeRemovals()
// In-flight listings retain completed records only until their stale Git read is projected.
export const finishedWorktreeRemovals = new WeakSet<WorktreeRemovalRecord>()
const claimedTrashPaths = new Set<string>()

const commitQueue = new WorktreeRemovalCommitQueue(
  (admissions) => journalRecords(admissions),
  (admissions) => {
    for (const record of admissions) {
      recordedWorktreeRemovals.add(record)
      failedWorktreeRemovals.delete(record.worktreeId)
    }
  }
)

function markTableDirty(): void {
  commitQueue.markDirty()
}

export function setWorktreeRemovalRecordsDirectory(directory: string | null): void {
  commitQueue.setDirectory(directory)
}

export function closeWorktreeRemovalRecords(): Promise<void> {
  return commitQueue.close()
}

export function persistWorktreeRemovalRecords(): Promise<void> {
  return commitQueue.enqueuePersist()
}

function journalRecords(
  admissions?: ReadonlyMap<string, WorktreeRemovalRecord>
): WorktreeRemovalRecord[] {
  const records = new Map(failedWorktreeRemovals)
  for (const record of pendingWorktreeRemovals.values()) {
    if (recordedWorktreeRemovals.has(record)) {
      records.set(record.worktreeId, record)
    }
  }
  if (admissions) {
    for (const record of admissions.values()) {
      records.set(record.worktreeId, record)
    }
  }
  return [...records.values()]
}

/** Commit accepted admissions in the next snapshot write; unrelated reservations stay excluded. */
export function recordWorktreeRemoval(record: WorktreeRemovalRecord): Promise<void> {
  return commitQueue.enqueueAdmission(record)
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
    markTableDirty()
  }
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
