import type { WorkspaceCleanupCandidate } from '#shared/workspace-cleanup/workspace-cleanup'
import { getWorkspaceCleanupCandidateHostId } from '#shared/workspace-cleanup/workspace-cleanup-host-identity'
import type {
  WorkspaceCleanupFailure,
  WorkspaceCleanupKeptReplacementFolder,
  WorkspaceCleanupRemoveResult
} from '@/store/slices/workspace-cleanup/workspace-cleanup-removal'
import {
  createCleanupPathLengthOrder,
  getSkippedAncestorMessage,
  WorkspaceCleanupBlockerIndex,
  type SkippedWorkspaceCleanupAncestor
} from './workspace-cleanup-ancestor-skips'
import { removeArrayEntry } from './workspace-cleanup-late-result-report'
import {
  appendRemovedRows,
  createWorkspaceCleanupErrorFailure,
  getWorkspaceCleanupTimeoutFailure,
  type RemovedRows
} from './workspace-cleanup-removal-settlement'
import { notifyWorkspaceCleanupRowObserver } from './workspace-cleanup-row-observer'
import { reclassifySkippedWorkspaceCleanupAncestors } from './workspace-cleanup-skipped-ancestor-reclassification'

export type WorkspaceCleanupRemovalProgress = {
  totalCount: number
  processedCount: number
  removedCount: number
  failedCount: number
}

type WorkspaceCleanupRemovalLedgerArgs = {
  candidates: readonly WorkspaceCleanupCandidate[]
  onProgress: (progress: WorkspaceCleanupRemovalProgress) => void
  onRowFailed?: (failure: WorkspaceCleanupFailure) => void
  onRowRemoved?: (candidate: WorkspaceCleanupCandidate) => void
  onRowKept?: (candidate: WorkspaceCleanupCandidate) => void
}

/** One run's queue and outcomes. Synchronous: no step may put a wait between a result and the next send. */
export function openWorkspaceCleanupRemovalLedger({
  candidates,
  onProgress,
  onRowFailed,
  onRowRemoved,
  onRowKept
}: WorkspaceCleanupRemovalLedgerArgs) {
  const removed: RemovedRows = { removedIds: [], removedIdentities: [] }
  const failures: WorkspaceCleanupFailure[] = []
  const keptReplacementFolders: WorkspaceCleanupKeptReplacementFolder[] = []
  const preservedBranches: NonNullable<WorkspaceCleanupRemoveResult['preservedBranches']> = []
  const blockerIndex = new WorkspaceCleanupBlockerIndex()
  // Past-deadline rows still remove; ancestor skips and toasts must not call them definitive failures.
  const provisionallyBlocked = new Set<WorkspaceCleanupCandidate>()
  const pendingSettlementFailures = new Set<WorkspaceCleanupFailure>()
  const skippedAncestors: SkippedWorkspaceCleanupAncestor[] = []
  let processedCount = 0

  const emitProgress = (): void => {
    onProgress({
      totalCount: candidates.length,
      processedCount,
      removedCount: removed.removedIds.length,
      failedCount: failures.length
    })
  }

  const markProcessed = (): void => {
    processedCount += 1
    emitProgress()
  }

  const reportFailures = (rowFailures: readonly WorkspaceCleanupFailure[]): void => {
    for (const failure of rowFailures) {
      failures.push(failure)
      notifyWorkspaceCleanupRowObserver(onRowFailed, failure)
    }
  }

  emitProgress()

  // Preserve child-before-parent deletion order even with per-row progress.
  const byPathLength = createCleanupPathLengthOrder(candidates)
  const queue = candidates.toReversed().sort(byPathLength)
  const retries: WorkspaceCleanupCandidate[] = []

  /** Skips a row whose nested workspace is still there; returns whether it did. */
  const skipIfBlocked = (candidate: WorkspaceCleanupCandidate): boolean => {
    const blockers = blockerIndex.findBlockingDescendants(candidate)
    if (blockers.length === 0) {
      return false
    }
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
    markProcessed()
    return true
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

  /** Adds a row's answer to the totals; returns whether its folder was kept. */
  const addResult = (result: WorkspaceCleanupRemoveResult): boolean => {
    appendRemovedRows(removed, result)
    keptReplacementFolders.push(...(result.keptReplacementFolders ?? []))
    preservedBranches.push(...(result.preservedBranches ?? []))
    reportFailures(result.failures)
    return Boolean(result.keptReplacementFolders?.length)
  }

  const recordResult = (
    candidate: WorkspaceCleanupCandidate,
    result: WorkspaceCleanupRemoveResult
  ): void => {
    const rowKept = addResult(result)
    if (result.failures.length > 0 || rowKept) {
      blockerIndex.add(candidate)
    }
    if (result.failures.length === 0) {
      notifyWorkspaceCleanupRowObserver(rowKept ? onRowKept : onRowRemoved, candidate)
    }
  }

  const recordError = (candidate: WorkspaceCleanupCandidate, error: unknown): void => {
    blockerIndex.add(candidate)
    reportFailures([createWorkspaceCleanupErrorFailure(candidate, error)])
  }

  /** The row counts as failed until its real answer arrives through the returned function. */
  const recordTimeout = (
    candidate: WorkspaceCleanupCandidate
  ): ((lateResult: WorkspaceCleanupRemoveResult) => void) => {
    const timeoutFailure = getWorkspaceCleanupTimeoutFailure(candidate)
    blockerIndex.add(candidate)
    provisionallyBlocked.add(candidate)
    pendingSettlementFailures.add(timeoutFailure)
    reportFailures([timeoutFailure])
    return (lateResult) => {
      removeArrayEntry(failures, timeoutFailure)
      pendingSettlementFailures.delete(timeoutFailure)
      provisionallyBlocked.delete(candidate)
      const rowKept = addResult(lateResult)
      if (lateResult.failures.length === 0) {
        if (!rowKept) {
          blockerIndex.remove(candidate)
        }
        notifyWorkspaceCleanupRowObserver(rowKept ? onRowKept : onRowRemoved, candidate)
      }
      resettleSkippedAncestors()
      emitProgress()
    }
  }

  const getResult = (): WorkspaceCleanupRemoveResult => ({
    ...removed,
    failures,
    ...(keptReplacementFolders.length > 0 ? { keptReplacementFolders } : {}),
    ...(preservedBranches.length > 0 ? { preservedBranches } : {})
  })

  return {
    blockerIndex,
    provisionallyBlocked,
    pendingSettlementFailures,
    skippedAncestors,
    takeNext: () => retries.pop() ?? queue.pop(),
    skipIfBlocked,
    recordResult,
    recordError,
    recordTimeout,
    markProcessed,
    getResult
  }
}
