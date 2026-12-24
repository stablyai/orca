// @protected-copy scope=file
import { toast } from 'sonner'
import {
  trySnapshotPruneBatchStep,
  type WorkspaceCleanupSnapshotPruneBatch
} from '../workspace-cleanup-snapshot-prune-batch'
import type { WorkspaceCleanupCandidate } from '../../../../../../shared/workspace-cleanup/workspace-cleanup'
import type {
  WorkspaceCleanupFailure,
  WorkspaceCleanupKeptReplacementFolder,
  WorkspaceCleanupRemoveOptions,
  WorkspaceCleanupRemoveResult
} from '@/store/slices/workspace-cleanup/workspace-cleanup-removal'
import { translate } from '@/i18n/i18n'
import { getWorkspaceCleanupCandidateHostId } from '../../../../../../shared/workspace-cleanup/workspace-cleanup-host-identity'
import { errorMessage } from '../../../../../../shared/errors/error-message'
import {
  createCleanupPathLengthOrder,
  getSkippedAncestorMessage,
  WorkspaceCleanupBlockerIndex,
  type SkippedWorkspaceCleanupAncestor
} from './workspace-cleanup-ancestor-skips'
import { createPostBatchLateSettlementReporter } from './workspace-cleanup-post-batch-late-settlement'
import {
  createWorkspaceCleanupErrorFailure,
  getWorkspaceCleanupTimeoutFailure,
  trackWorkspaceCleanupLateSettlement,
  waitForWorkspaceCleanupRemovalWithTimeout,
  type WorkspaceCleanupLateSettlementReporter,
  type WorkspaceCleanupLateSettlementTracker
} from './workspace-cleanup-removal-settlement'
import { showWorkspaceCleanupRemovalResultToasts } from './workspace-cleanup-removal-toasts'
import {
  removeArrayEntry,
  reportLateWorkspaceCleanupResult
} from './workspace-cleanup-late-result-report'
import { notifyWorkspaceCleanupRowObserver } from './workspace-cleanup-row-observer'
import { reclassifySkippedWorkspaceCleanupAncestors } from './workspace-cleanup-skipped-ancestor-reclassification'

const DEFAULT_WORKSPACE_CLEANUP_REMOVAL_TIMEOUT_MS = 120_000
const DEFAULT_WORKSPACE_CLEANUP_SETTLEMENT_GRACE_MS = 5_000

export type WorkspaceCleanupRemovalProgress = {
  totalCount: number
  processedCount: number
  removedCount: number
  failedCount: number
}

export type WorkspaceCleanupBackgroundRemovalArgs = {
  candidates: readonly WorkspaceCleanupCandidate[]
  removeCandidates: (
    worktreeIds: readonly string[],
    options?: WorkspaceCleanupRemoveOptions
  ) => Promise<WorkspaceCleanupRemoveResult>
  onProgress: (progress: WorkspaceCleanupRemovalProgress) => void
  onResult?: (result: WorkspaceCleanupRemoveResult) => void
  // IPC cannot be canceled; timeout is provisional until authoritative settlement replaces its UI.
  onLateResult?: (result: WorkspaceCleanupRemoveResult) => void
  onError?: (error: unknown) => void
  canReportFailure?: (identity: string) => boolean
  // Report preflight/nested-workspace failures immediately so queued overlays clear before batch completion.
  onRowFailed?: (failure: WorkspaceCleanupFailure) => void
  /** Rows delete one at a time; these let a step show which row is current and which finished. */
  onRowStarted?: (candidate: WorkspaceCleanupCandidate) => void
  onRowRemoved?: (candidate: WorkspaceCleanupCandidate) => void
  onRowKept?: (candidate: WorkspaceCleanupCandidate) => void
  removalTimeoutMs?: number
  removalSettlementGraceMs?: number
  snapshotPruneBatch?: WorkspaceCleanupSnapshotPruneBatch
  getRemoveOptions?: (candidate: WorkspaceCleanupCandidate) => WorkspaceCleanupRemoveOptions
}

export function startWorkspaceCleanupBackgroundRemoval({
  candidates,
  removeCandidates,
  onProgress,
  onResult,
  onLateResult,
  onError,
  canReportFailure,
  onRowFailed,
  onRowStarted,
  onRowRemoved,
  onRowKept,
  removalTimeoutMs = DEFAULT_WORKSPACE_CLEANUP_REMOVAL_TIMEOUT_MS,
  removalSettlementGraceMs = DEFAULT_WORKSPACE_CLEANUP_SETTLEMENT_GRACE_MS,
  snapshotPruneBatch,
  getRemoveOptions
}: WorkspaceCleanupBackgroundRemovalArgs): void {
  if (candidates.length === 0) {
    try {
      onResult?.({ removedIds: [], removedIdentities: [], failures: [] })
    } catch (callbackError) {
      console.error('Workspace cleanup result callback failed', callbackError)
    }
    return
  }

  const removedIds: string[] = []
  const removedIdentities: string[] = []
  const failures: WorkspaceCleanupFailure[] = []
  const keptReplacementFolders: WorkspaceCleanupKeptReplacementFolder[] = []
  const preservedBranches: NonNullable<WorkspaceCleanupRemoveResult['preservedBranches']> = []
  const blockerIndex = new WorkspaceCleanupBlockerIndex()
  const lateSettlementTrackers: WorkspaceCleanupLateSettlementTracker[] = []
  // Past-deadline rows still remove; ancestor skips and toasts must not call them definitive failures.
  const provisionallyBlocked = new Set<WorkspaceCleanupCandidate>()
  const pendingSettlementFailures = new Set<WorkspaceCleanupFailure>()
  const skippedAncestors: SkippedWorkspaceCleanupAncestor[] = []
  let processedCount = 0

  const emitProgress = (): void => {
    onProgress({
      totalCount: candidates.length,
      processedCount,
      removedCount: removedIds.length,
      failedCount: failures.length
    })
  }

  const reportFailures = (rowFailures: readonly WorkspaceCleanupFailure[]): void => {
    for (const failure of rowFailures) {
      failures.push(failure)
      notifyWorkspaceCleanupRowObserver(onRowFailed, failure)
    }
  }

  const detachAllLateResultReconcilers = (
    getReportAfterBatchResult?: (
      candidate: WorkspaceCleanupLateSettlementTracker['candidate']
    ) => WorkspaceCleanupLateSettlementReporter
  ): void => {
    for (const tracker of lateSettlementTrackers) {
      tracker.detach(getReportAfterBatchResult?.(tracker.candidate))
    }
  }

  emitProgress()

  // Preserve child-before-parent deletion order even with per-row progress.
  const byPathLength = createCleanupPathLengthOrder(candidates)
  const queue = candidates.toReversed().sort(byPathLength)
  const retries: WorkspaceCleanupCandidate[] = []

  const skipBlockedAncestor = (
    candidate: WorkspaceCleanupCandidate,
    blockers: readonly WorkspaceCleanupCandidate[]
  ): void => {
    const provisional = blockers.every((blocker) => provisionallyBlocked.has(blocker))
    const failure: WorkspaceCleanupFailure = {
      worktreeId: candidate.worktreeId,
      executionHostId: getWorkspaceCleanupCandidateHostId(candidate),
      displayName: candidate.displayName,
      ...(candidate.branch ? { branch: candidate.branch } : {}),
      provisional,
      ...(!provisional ? { reasonCode: 'nested-workspace-failed' as const } : {}),
      message: getSkippedAncestorMessage(provisional)
    }
    if (provisional) {
      provisionallyBlocked.add(candidate)
    }
    blockerIndex.add(candidate)
    skippedAncestors.push({ candidate, failure, provisional })
    reportFailures([failure])
    processedCount += 1
    emitProgress()
  }

  // Recompute ancestor skips from current blockers so late child success can unblock retries.
  const resettleSkippedAncestors = (): void => {
    const { unblocked, updatedFailures } = reclassifySkippedWorkspaceCleanupAncestors({
      skippedAncestors,
      blockerIndex,
      provisionallyBlocked,
      failures
    })
    for (const failure of updatedFailures) {
      notifyWorkspaceCleanupRowObserver(onRowFailed, failure)
    }
    // A child can unblock again while its parent is already queued for retry.
    if (unblocked.length > 0) {
      processedCount -= unblocked.length
      retries.push(...unblocked)
      retries.sort(byPathLength)
    }
  }

  void (async () => {
    let batch = snapshotPruneBatch
    if (batch && !(await trySnapshotPruneBatchStep(batch, 'begin'))) {
      batch = undefined
    }
    try {
      // A late child can unblock an ancestor while the snapshot is being written.
      for (;;) {
        const candidate = retries.pop() ?? queue.pop()
        if (!candidate) {
          if (!batch) {
            break
          }
          await trySnapshotPruneBatchStep(batch, 'finish')
          batch = undefined
          continue
        }
        const blockers = blockerIndex.findBlockingDescendants(candidate)
        if (blockers.length > 0) {
          skipBlockedAncestor(candidate, blockers)
          continue
        }
        try {
          notifyWorkspaceCleanupRowObserver(onRowStarted, candidate)
          const outcome = await waitForWorkspaceCleanupRemovalWithTimeout(
            removeCandidates([candidate.worktreeId], {
              approvedCandidates: [candidate],
              ...getRemoveOptions?.(candidate),
              ...(batch ? { snapshotPruneBatchId: batch.batchId } : {})
            }),
            removalTimeoutMs,
            removalSettlementGraceMs
          )
          if (outcome.status === 'rejected') {
            throw outcome.error
          }
          if (outcome.status === 'unresolved') {
            const timeoutFailure = getWorkspaceCleanupTimeoutFailure(candidate)
            blockerIndex.add(candidate)
            provisionallyBlocked.add(candidate)
            pendingSettlementFailures.add(timeoutFailure)
            reportFailures([timeoutFailure])
            // Retain authoritative IPC settlement after timeout without prematurely unblocking ancestors; post-batch reporting still reclassifies skips.
            lateSettlementTrackers.push(
              trackWorkspaceCleanupLateSettlement(outcome.settlement, candidate, (lateResult) => {
                removeArrayEntry(failures, timeoutFailure)
                pendingSettlementFailures.delete(timeoutFailure)
                provisionallyBlocked.delete(candidate)
                removedIds.push(...lateResult.removedIds)
                removedIdentities.push(...(lateResult.removedIdentities ?? []))
                keptReplacementFolders.push(...(lateResult.keptReplacementFolders ?? []))
                preservedBranches.push(...(lateResult.preservedBranches ?? []))
                reportFailures(lateResult.failures)
                const lateKept = Boolean(lateResult.keptReplacementFolders?.length)
                if (lateResult.failures.length === 0) {
                  if (!lateKept) {
                    blockerIndex.remove(candidate)
                  }
                  notifyWorkspaceCleanupRowObserver(lateKept ? onRowKept : onRowRemoved, candidate)
                }
                resettleSkippedAncestors()
                emitProgress()
              })
            )
            continue
          }
          const result = outcome.result
          removedIds.push(...result.removedIds)
          removedIdentities.push(...(result.removedIdentities ?? []))
          keptReplacementFolders.push(...(result.keptReplacementFolders ?? []))
          preservedBranches.push(...(result.preservedBranches ?? []))
          reportFailures(result.failures)
          const rowKept = Boolean(result.keptReplacementFolders?.length)
          if (result.failures.length > 0 || rowKept) {
            blockerIndex.add(candidate)
          }
          if (result.failures.length === 0) {
            notifyWorkspaceCleanupRowObserver(rowKept ? onRowKept : onRowRemoved, candidate)
          }
        } catch (error: unknown) {
          blockerIndex.add(candidate)
          reportFailures([createWorkspaceCleanupErrorFailure(candidate, error)])
        } finally {
          processedCount += 1
          emitProgress()
        }
      }
    } finally {
      if (batch) {
        await trySnapshotPruneBatchStep(batch, 'finish')
      }
    }

    detachAllLateResultReconcilers(
      createPostBatchLateSettlementReporter({
        skippedAncestors,
        failedCandidates: blockerIndex.values(),
        provisionallyBlocked,
        removeCandidates,
        removalTimeoutMs,
        removalSettlementGraceMs,
        onRowStarted: (candidate) => notifyWorkspaceCleanupRowObserver(onRowStarted, candidate),
        reportResult: (result, pending) =>
          reportLateWorkspaceCleanupResult(result, onLateResult, pending, canReportFailure)
      })
    )
    blockerIndex.clear()
    const result: WorkspaceCleanupRemoveResult = {
      removedIds,
      removedIdentities,
      failures,
      ...(keptReplacementFolders.length > 0 ? { keptReplacementFolders } : {}),
      ...(preservedBranches.length > 0 ? { preservedBranches } : {})
    }
    try {
      onResult?.(result)
    } catch (callbackError) {
      console.error('Workspace cleanup result callback failed', callbackError)
    }

    showWorkspaceCleanupRemovalResultToasts(result, pendingSettlementFailures, canReportFailure)
  })().catch((error: unknown) => {
    detachAllLateResultReconcilers()
    blockerIndex.clear()
    onError?.(error)
    toast.error(
      translate(
        'auto.components.workspace.cleanup.backgroundRemoval.error',
        'Workspace cleanup failed'
      ),
      {
        description: errorMessage(error)
      }
    )
  })
}
