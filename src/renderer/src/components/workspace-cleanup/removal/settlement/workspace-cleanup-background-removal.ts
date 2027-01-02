// @protected-copy scope=file
import { toast } from 'sonner'
import {
  trySnapshotPruneBatchStep,
  type WorkspaceCleanupSnapshotPruneBatch
} from '../workspace-cleanup-snapshot-prune-batch'
import type { WorkspaceCleanupCandidate } from '#shared/workspace-cleanup/workspace-cleanup'
import type {
  WorkspaceCleanupFailure,
  WorkspaceCleanupRemoveOptions,
  WorkspaceCleanupRemoveResult
} from '@/store/slices/workspace-cleanup/workspace-cleanup-removal'
import { translate } from '@/i18n/i18n'
import { errorMessage } from '#shared/errors/error-message'
import { createPostBatchLateSettlementReporter } from './workspace-cleanup-post-batch-late-settlement'
import {
  trackWorkspaceCleanupLateSettlement,
  waitForWorkspaceCleanupRemovalWithTimeout,
  type WorkspaceCleanupLateSettlementReporter,
  type WorkspaceCleanupLateSettlementTracker
} from './workspace-cleanup-removal-settlement'
import { showWorkspaceCleanupRemovalResultToasts } from './workspace-cleanup-removal-toasts'
import {
  openWorkspaceCleanupRemovalLedger,
  type WorkspaceCleanupRemovalProgress
} from './workspace-cleanup-removal-ledger'
import { reportLateWorkspaceCleanupResult } from './workspace-cleanup-late-result-report'
import { notifyWorkspaceCleanupRowObserver } from './workspace-cleanup-row-observer'

const DEFAULT_WORKSPACE_CLEANUP_REMOVAL_TIMEOUT_MS = 120_000
const DEFAULT_WORKSPACE_CLEANUP_SETTLEMENT_GRACE_MS = 5_000

export type { WorkspaceCleanupRemovalProgress } from './workspace-cleanup-removal-ledger'

type WorkspaceCleanupBackgroundRemovalArgs = {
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

  const lateSettlementTrackers: WorkspaceCleanupLateSettlementTracker[] = []
  const detachAllLateResultReconcilers = (
    getReportAfterBatchResult?: (
      candidate: WorkspaceCleanupLateSettlementTracker['candidate']
    ) => WorkspaceCleanupLateSettlementReporter
  ): void => {
    for (const tracker of lateSettlementTrackers) {
      tracker.detach(getReportAfterBatchResult?.(tracker.candidate))
    }
  }

  const ledger = openWorkspaceCleanupRemovalLedger({
    candidates,
    onProgress,
    onRowFailed,
    onRowRemoved,
    onRowKept
  })

  void (async () => {
    let batch = snapshotPruneBatch
    if (batch && !(await trySnapshotPruneBatchStep(batch, 'begin'))) {
      batch = undefined
    }
    try {
      // A late child can unblock an ancestor while the snapshot is being written.
      for (;;) {
        const candidate = ledger.takeNext()
        if (!candidate) {
          if (!batch) {
            break
          }
          await trySnapshotPruneBatchStep(batch, 'finish')
          batch = undefined
          continue
        }
        if (ledger.skipIfBlocked(candidate)) {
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
            const recordLateResult = ledger.recordTimeout(candidate)
            // Retain authoritative IPC settlement after timeout without prematurely unblocking ancestors; post-batch reporting still reclassifies skips.
            lateSettlementTrackers.push(
              trackWorkspaceCleanupLateSettlement(outcome.settlement, candidate, recordLateResult)
            )
            continue
          }
          ledger.recordResult(candidate, outcome.result)
        } catch (error: unknown) {
          ledger.recordError(candidate, error)
        } finally {
          ledger.markProcessed()
        }
      }
    } finally {
      if (batch) {
        await trySnapshotPruneBatchStep(batch, 'finish')
      }
    }

    detachAllLateResultReconcilers(
      createPostBatchLateSettlementReporter({
        skippedAncestors: ledger.skippedAncestors,
        failedCandidates: ledger.blockerIndex.values(),
        provisionallyBlocked: ledger.provisionallyBlocked,
        removeCandidates,
        removalTimeoutMs,
        removalSettlementGraceMs,
        onRowStarted: (candidate) => notifyWorkspaceCleanupRowObserver(onRowStarted, candidate),
        reportResult: (result, pending) =>
          reportLateWorkspaceCleanupResult(result, onLateResult, pending, canReportFailure)
      })
    )
    ledger.blockerIndex.clear()
    const result = ledger.getResult()
    try {
      onResult?.(result)
    } catch (callbackError) {
      console.error('Workspace cleanup result callback failed', callbackError)
    }

    showWorkspaceCleanupRemovalResultToasts(
      result,
      ledger.pendingSettlementFailures,
      canReportFailure
    )
  })().catch((error: unknown) => {
    detachAllLateResultReconcilers()
    ledger.blockerIndex.clear()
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
