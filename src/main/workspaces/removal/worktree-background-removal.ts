import {
  addPendingRemoval,
  settlementsByWorktreeId,
  type RemovalSettlement
} from './worktree-removal-settlement'
export { readCheckoutMarkerIdentity as markerIdentity } from './worktree-removal-gitdir-identity'
export { waitForPendingWorktreeRemoval } from './worktree-removal-deferred-resume'
export {
  waitForWorktreeRemovalAcceptance,
  finishAcceptedWorktreeRemoval
} from './worktree-removal-settlement'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import type { RemoveWorktreeResult } from '#shared/worktree/create-types'
import type { GitWorktreeInfo } from '#shared/worktree/types'
import { normalizeLocalBranchRef } from '../../git/worktrees/worktree-operation-options'
import { acquireWatcherRemovalGate, type WatcherRemovalGate } from './watcher-removal-gate'
import { runWorktreeChangeInvalidators } from '../catalog/worktree-change-invalidators'
import { parseWslPath } from '../../wsl/filesystem/unc-path-access'
import {
  resumeWorktreeRemovalUnlessStopped,
  waitForPendingWorktreeRemoval
} from './worktree-removal-deferred-resume'
import { readWorktreeRemovalJournal, type WorktreeRemovalRecord } from './worktree-removal-records'
import { movedCheckoutError, movedCheckoutMessage } from './worktree-trash-rename'
import { failureLeftByGit } from './worktree-removal-failure'
import { assertRetryableRegisteredCheckout } from './worktree-removal-leftover'
import {
  closeWorktreeRemovalRecords,
  failedWorktreeRemovals,
  finishedWorktreeRemovals,
  pendingWorktreeRemovals,
  persistWorktreeRemovalRecords,
  recordedWorktreeRemovals,
  recordWorktreeRemoval,
  restoreRemovedProjectIds,
  setWorktreeRemovalRecordsDirectory
} from './worktree-removal-table'
import { worktreeRemovalLifetime } from './worktree-removal-lifetime'

export type BackgroundWorktreeRemovalJob = {
  /** Abort only the checkout delete on orderly quit. */
  run: (stopSignal: AbortSignal) => Promise<RemoveWorktreeResult>
  /** Publish on acceptance and after removing the pending entry. */
  publish: () => void
  /** Release teardown fences when durable admission fails before run can take ownership. */
  admissionFailed?: () => Promise<void>
}

const jobsByWorktreeId = new Map<string, Promise<void>>()
// Loaded removals' terminal/watcher fences, held until the resumed job takes its own gate.
const startupFencesByWorktreeId = new Map<string, WatcherRemovalGate>()

/** Load removal fences before session restore can reopen terminals or watchers in incomplete checkouts. */
export async function loadWorktreeRemovalRecords(
  directory: string,
  hasRepo: (repoId: string) => boolean = () => true
): Promise<void> {
  setWorktreeRemovalRecordsDirectory(directory)
  let droppedFailure = false
  const journal = await readWorktreeRemovalJournal(directory)
  restoreRemovedProjectIds(journal.removedProjectIds)
  for (const record of journal.removals) {
    if (record.failure) {
      // Removed repos have no listing to clear a failed-removal record.
      if (hasRepo(record.repoId)) {
        if (record.trashPath) {
          // Older failures suggested removing the original path, which can now hold a new checkout.
          const advice = ` If you removed the folder at ${record.worktreePath} yourself, retry deletion to finish cleanup.`
          const { message } = record.failure
          record.failure.message = movedCheckoutMessage(
            message.endsWith(advice) ? message.slice(0, -advice.length) : message
          )
        }
        failedWorktreeRemovals.set(record.worktreeId, record)
      } else {
        droppedFailure = true
      }
      continue
    }
    if (!pendingWorktreeRemovals.has(record.worktreeId)) {
      recordedWorktreeRemovals.add(record)
      addPendingRemoval(record).accept()
      try {
        startupFencesByWorktreeId.set(
          record.worktreeId,
          acquireWatcherRemovalGate(record.trashPath ?? record.worktreePath)
        )
      } catch {
        // An overlapping loaded removal already fences this path.
      }
    }
  }
  if (droppedFailure) {
    await persistWorktreeRemovalRecords()
  }
}

/** Release in the same tick that the resumed job acquires its own removal gate. */
export function releaseStartupRemovalFence(worktreeId: string): void {
  startupFencesByWorktreeId.get(worktreeId)?.release()
  startupFencesByWorktreeId.delete(worktreeId)
}

export function removesInBackground(
  worktreePath: string,
  options: { wslDistro?: string }
): boolean {
  return !options.wslDistro && !parseWslPath(worktreePath)
}

/** Detach deletion from the request so client disconnects and request timeouts cannot interrupt it. */
export function startBackgroundWorktreeRemoval(
  args: {
    removal: Pick<
      WorktreeRemovalRecord,
      | 'worktreeId'
      | 'repoId'
      | 'repoPath'
      | 'deleteBranch'
      | 'force'
      | 'keepCompanionChanges'
      | 'gitdir'
      | 'checkoutRootId'
    > & { worktree: Pick<GitWorktreeInfo, 'path' | 'branch' | 'head'> }
  } & BackgroundWorktreeRemovalJob
): Promise<RemoveWorktreeResult> {
  const pending = waitForPendingWorktreeRemoval(
    args.removal.worktreeId,
    undefined,
    args.removal.deleteBranch
  )
  if (pending) {
    return pending
  }
  const { worktree, ...accepted } = args.removal
  const record: WorktreeRemovalRecord = {
    ...accepted,
    worktreePath: worktree.path,
    branch: normalizeLocalBranchRef(worktree.branch),
    head: worktree.head,
    requestedAt: Date.now()
  }
  const previous = failedWorktreeRemovals.get(record.worktreeId)
  const recovery =
    (previous?.checkoutRootId || previous?.gitdir) &&
    previous.gitdir === record.gitdir &&
    (!previous.checkoutRootId || previous.checkoutRootId === record.checkoutRootId)
      ? previous
      : undefined
  const settlement = addPendingRemoval(record)
  runBackgroundWorktreeRemoval(record, args, recordWorktreeRemoval(record), recovery)
  return settlement.result
}

/** Retry a failed removal, honoring an explicit branch choice on retry since the earlier attempt did not complete. */
export function retryFailedWorktreeRemoval(
  worktreeId: string,
  hostId: ExecutionHostId | undefined,
  jobFor: (record: WorktreeRemovalRecord) => BackgroundWorktreeRemovalJob,
  force?: boolean,
  deleteBranch?: boolean,
  keepCompanionChanges?: boolean
): Promise<RemoveWorktreeResult> | undefined {
  const pending = waitForPendingWorktreeRemoval(worktreeId, hostId, deleteBranch)
  if (pending) {
    return pending
  }
  const failed =
    (hostId ?? LOCAL_EXECUTION_HOST_ID) === LOCAL_EXECUTION_HOST_ID
      ? failedWorktreeRemovals.get(worktreeId)
      : undefined
  if (!failed) {
    return waitForPendingWorktreeRemoval(worktreeId, hostId, deleteBranch)
  }
  const release = worktreeRemovalLifetime.acquirePreparation()
  try {
    const { failure: _failure, ...original } = failed
    const record: WorktreeRemovalRecord = {
      ...original,
      force: force ?? original.force,
      // Whoever forces this retry decides; without a choice the first request's protection stays.
      keepCompanionChanges:
        force === undefined ? original.keepCompanionChanges : keepCompanionChanges,
      deleteBranch: deleteBranch ?? original.deleteBranch,
      requestedAt: Date.now()
    }
    const settlement = addPendingRemoval(record)
    const job = jobFor(record)
    const leftoverOnly: BackgroundWorktreeRemovalJob = {
      ...job,
      run: async (stopSignal) => {
        // A newly registered checkout at the original path survives when only trashPath is being deleted;
        // an original partial-removal registration remains retryable once blocking files are cleared.
        if (!record.trashPath) {
          await assertRetryableRegisteredCheckout(record, { signal: stopSignal })
        }
        return job.run(stopSignal)
      }
    }
    runBackgroundWorktreeRemoval(record, leftoverOnly, recordWorktreeRemoval(record), failed)
    return settlement.result
  } finally {
    release()
  }
}

/**
 * `stoppedDistroOf`: the stopped WSL distro a record's Git would run in. Resuming is no user act,
 * so such a record stays pending and resumes once that distro runs.
 */
export function resumeInterruptedWorktreeRemovals(
  jobFor: (record: WorktreeRemovalRecord) => BackgroundWorktreeRemovalJob,
  stoppedDistroOf?: (record: WorktreeRemovalRecord) => Promise<string | null>
): void {
  if (worktreeRemovalLifetime.closing) {
    return
  }
  const resume = (record: WorktreeRemovalRecord): Promise<void> | undefined => {
    if (
      !worktreeRemovalLifetime.closing &&
      pendingWorktreeRemovals.get(record.worktreeId) === record &&
      !jobsByWorktreeId.has(record.worktreeId)
    ) {
      runBackgroundWorktreeRemoval(record, jobFor(record), Promise.resolve(), record)
    }
    return jobsByWorktreeId.get(record.worktreeId)
  }
  for (const record of pendingWorktreeRemovals.values()) {
    if (jobsByWorktreeId.has(record.worktreeId)) {
      continue
    }
    if (!stoppedDistroOf) {
      resume(record)
      continue
    }
    void resumeWorktreeRemovalUnlessStopped(
      record.worktreeId,
      () => stoppedDistroOf(record),
      () => resume(record)
    )
  }
}

/** Abort checkout deletes on quit without waiting for Git to exit. */
export function stopBackgroundWorktreeRemovals(): void {
  worktreeRemovalLifetime.abortCleanup()
}

function runBackgroundWorktreeRemoval(
  record: WorktreeRemovalRecord,
  job: BackgroundWorktreeRemovalJob,
  recorded: Promise<void>,
  recovery?: WorktreeRemovalRecord
): void {
  const signal = worktreeRemovalLifetime.signal
  const settled: Promise<void> = settleBackgroundWorktreeRemoval(
    record,
    settlementsByWorktreeId.get(record.worktreeId),
    job,
    recorded,
    signal,
    recovery
  ).finally(() => {
    if (jobsByWorktreeId.get(record.worktreeId) === settled) {
      jobsByWorktreeId.delete(record.worktreeId)
    }
  })
  jobsByWorktreeId.set(record.worktreeId, settled)
}

async function settleBackgroundWorktreeRemoval(
  record: WorktreeRemovalRecord,
  settlement: RemovalSettlement | undefined,
  job: BackgroundWorktreeRemovalJob,
  recorded: Promise<void>,
  stopSignal: AbortSignal,
  recovery?: WorktreeRemovalRecord
): Promise<void> {
  try {
    await recorded
  } catch (error) {
    const refusal = new Error(
      'Could not start deletion. The workspace is still on disk; reopen any stopped terminals and try again.',
      { cause: error }
    )
    if (pendingWorktreeRemovals.get(record.worktreeId) === record) {
      pendingWorktreeRemovals.delete(record.worktreeId)
      settlementsByWorktreeId.delete(record.worktreeId)
    }
    try {
      await job.admissionFailed?.()
    } catch (cleanupError) {
      console.warn('[worktrees] failed to release refused removal', cleanupError)
    }
    settlement?.refuse(refusal)
    settlement?.reject(refusal)
    publishSafely(job.publish)
    return
  }
  if (settlement) {
    settlement.accept()
  }
  publishSafely(job.publish)
  let settle: (settlement: RemovalSettlement) => void
  let failure: WorktreeRemovalRecord['failure']
  try {
    if (stopSignal.aborted) {
      return
    }
    const result = await job.run(stopSignal)
    if (!result.replacementCheckoutAtPath) {
      finishedWorktreeRemovals.add(record)
    }
    settle = (settlement) => settlement.resolve(result)
  } catch (error) {
    if (stopSignal.aborted) {
      // Keep the record so the next start resumes this interrupted delete.
      return
    }
    const reason = record.trashPath ? movedCheckoutError(error) : error
    console.warn(`[worktrees] background removal of ${record.worktreePath} failed`, reason)
    settle = (settlement) => settlement.reject(reason)
    // Git may drop registration before file deletion fails; keep the leftover listed for an explicit retry.
    failure = await failureLeftByGit(record, reason, recovery)
  } finally {
    // A resumed job that ended before taking its own gate still holds the fence loading gave it.
    releaseStartupRemovalFence(record.worktreeId)
  }
  // Clear failed jobs too so their rows offer Delete again; never retry them unseen.
  const cleared = pendingWorktreeRemovals.get(record.worktreeId) === record
  if (cleared) {
    pendingWorktreeRemovals.delete(record.worktreeId)
    settlementsByWorktreeId.delete(record.worktreeId)
    if (failure) {
      failedWorktreeRemovals.set(record.worktreeId, { ...record, failure })
    }
  }
  // Completion or failure may have changed Git state; publishWorktreeRemovalChange is notify-only.
  runWorktreeChangeInvalidators(record.repoId)
  // IPC and RPC coalesce separately; a replacement record must not strand this run's waiting request.
  if (settlement) {
    settle(settlement)
  }
  // Notify before persistence; a crash can safely resume and re-derive what remains from Git.
  publishSafely(job.publish)
  if (cleared) {
    await persistWorktreeRemovalRecords()
  }
}

function publishSafely(publish: () => void): void {
  try {
    publish()
  } catch (error) {
    console.error('[worktrees] failed to publish background removal state', error)
  }
}

export async function drainBackgroundWorktreeRemovals(): Promise<void> {
  const results = await Promise.allSettled(jobsByWorktreeId.values())
  await closeWorktreeRemovalRecords()
  const errors = results.flatMap((result) => (result.status === 'rejected' ? [result.reason] : []))
  if (errors.length > 0) {
    throw new AggregateError(errors, 'Could not finish stopping workspace deletion.')
  }
}
