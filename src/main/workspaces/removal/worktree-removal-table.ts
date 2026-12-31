import { WorktreeRemovalReservations } from './worktree-removal-reservations'
import { lstat } from 'node:fs/promises'
import { getErrorCode } from '../../git/worktrees/worktree-operation-options'
import { areWorktreePathsEqual } from '../../git/worktrees/catalog/worktree-path-comparison'
import type { WorktreeRemovalRecord } from './worktree-removal-records'
import { WorktreeRemovalCommitQueue } from './worktree-removal-commit-queue'

class TrackedPendingWorktreeRemovals extends WorktreeRemovalReservations {
  override set(id: string, record: WorktreeRemovalRecord): this {
    const previous = this.get(id)
    if (previous === record) {
      return this
    }
    super.set(id, record)
    if (
      (previous && recordedWorktreeRemovals.has(previous)) ||
      recordedWorktreeRemovals.has(record)
    ) {
      markTableDirty()
    }
    return this
  }

  override delete(id: string): boolean {
    const previous = this.get(id)
    const deleted = super.delete(id)
    if (deleted && previous && recordedWorktreeRemovals.has(previous)) {
      markTableDirty()
    }
    return deleted
  }

  override clear(): void {
    let hadRecorded = false
    for (const record of this.values()) {
      if (recordedWorktreeRemovals.has(record)) {
        hadRecorded = true
        break
      }
    }
    super.clear()
    if (hadRecorded) {
      markTableDirty()
    }
  }
}

class TrackedFailedWorktreeRemovals extends WorktreeRemovalReservations {
  override set(id: string, record: WorktreeRemovalRecord): this {
    super.set(id, record)
    markTableDirty()
    return this
  }

  override delete(id: string): boolean {
    const deleted = super.delete(id)
    if (deleted) {
      markTableDirty()
    }
    return deleted
  }

  override clear(): void {
    const hadEntries = this.size > 0
    super.clear()
    if (hadEntries) {
      markTableDirty()
    }
  }
}

export const recordedWorktreeRemovals = new WeakSet<WorktreeRemovalRecord>()
export const pendingWorktreeRemovals: WorktreeRemovalReservations =
  new TrackedPendingWorktreeRemovals()
// Failed leftovers stay visible until gone/replaced or their repo is removed; never retry without a request.
export const failedWorktreeRemovals: WorktreeRemovalReservations =
  new TrackedFailedWorktreeRemovals()
// In-flight listings retain completed records only until their stale Git read is projected.
export const finishedWorktreeRemovals = new WeakSet<WorktreeRemovalRecord>()

// Unlike a workspace, a project cannot be proven gone later: an unlisted one may be a restored profile's.
const removedProjectIds = new Set<string>()

const commitQueue = new WorktreeRemovalCommitQueue(
  (admissions) => journalRecords(admissions),
  (admissions) => {
    for (const record of admissions) {
      recordedWorktreeRemovals.add(record)
      failedWorktreeRemovals.delete(record.worktreeId)
    }
  },
  listRemovedProjectIds
)

function markTableDirty(): void {
  commitQueue.markDirty()
}

export function listRemovedProjectIds(): string[] {
  return [...removedProjectIds]
}

export function restoreRemovedProjectIds(ids: Iterable<string>): void {
  for (const id of ids) {
    removedProjectIds.add(id)
  }
}

/** Saved before the project's row goes; a failed write is logged and never blocks the removal. */
export function recordRemovedProject(id: string): Promise<void> {
  removedProjectIds.add(id)
  markTableDirty()
  return persistWorktreeRemovalRecords()
}

export function forgetRemovedProjectRecord(id: string): void {
  if (removedProjectIds.delete(id)) {
    markTableDirty()
    void persistWorktreeRemovalRecords()
  }
}

export function setWorktreeRemovalRecordsDirectory(directory: string | null): void {
  removedProjectIds.clear()
  commitQueue.setDirectory(directory)
}

export function closeWorktreeRemovalRecords(): Promise<void> {
  return commitQueue.close()
}

export function persistWorktreeRemovalRecords(): Promise<void> {
  return commitQueue.enqueuePersist()
}

export function clearFailedWorktreeRemovalRecord(worktreeId: string): void {
  if (failedWorktreeRemovals.delete(worktreeId)) {
    void persistWorktreeRemovalRecords()
  }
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

/** A later retry sees an unregistered folder and cannot rediscover the detached branch Git saved. */
export async function recordWorktreeDetachedBranch(
  worktreeId: string,
  branch: WorktreeRemovalRecord['preservedBranch']
): Promise<void> {
  const pending = pendingWorktreeRemovals.get(worktreeId)
  if (pending && branch) {
    pending.preservedBranch = branch
    markTableDirty()
    await persistWorktreeRemovalRecords()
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
    pending.trashPath = trashPath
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
