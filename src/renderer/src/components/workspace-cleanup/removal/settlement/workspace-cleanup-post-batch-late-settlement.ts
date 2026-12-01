import type { WorkspaceCleanupCandidate } from '../../../../../../shared/workspace-cleanup/workspace-cleanup'
import type {
  WorkspaceCleanupFailure,
  WorkspaceCleanupRemoveOptions,
  WorkspaceCleanupRemoveResult
} from '@/store/slices/workspace-cleanup/workspace-cleanup-removal'
import {
  getSkippedAncestorMessage,
  isStrictWorkspaceCleanupDescendant,
  type SkippedWorkspaceCleanupAncestor
} from './workspace-cleanup-ancestor-skips'
import {
  getWorkspaceCleanupTimeoutFailure,
  trackWorkspaceCleanupLateSettlement,
  waitForWorkspaceCleanupRemovalWithTimeout,
  type WorkspaceCleanupLateSettlementCandidate,
  type WorkspaceCleanupLateSettlementReporter
} from './workspace-cleanup-removal-settlement'
import { reclassifySkippedWorkspaceCleanupAncestors } from './workspace-cleanup-skipped-ancestor-reclassification'
import {
  getWorkspaceCleanupCandidateHostId,
  getWorkspaceCleanupCandidateIdentity
} from '../../../../../../shared/workspace-cleanup/workspace-cleanup-host-identity'

type WorkspaceCleanupRemoveCandidates = (
  worktreeIds: readonly string[],
  options?: WorkspaceCleanupRemoveOptions
) => Promise<WorkspaceCleanupRemoveResult>

type PostBatchLateSettlementState = {
  skippedAncestors: SkippedWorkspaceCleanupAncestor[]
  failedCandidates: WorkspaceCleanupCandidate[]
  failures: WorkspaceCleanupFailure[]
  supersededTimeouts: WeakSet<WorkspaceCleanupFailure>
  provisionallyBlocked: Set<WorkspaceCleanupCandidate>
  removeCandidates: WorkspaceCleanupRemoveCandidates | null
  removalTimeoutMs: number
  removalSettlementGraceMs: number
  onRowStarted: ((candidate: WorkspaceCleanupCandidate) => void) | undefined
}

export type PostBatchLateSettlementResultReporter = (
  result: WorkspaceCleanupRemoveResult,
  pendingSettlementFailures?: ReadonlySet<WorkspaceCleanupFailure>
) => void

export type PostBatchLateSettlementReporterSelector = (
  candidate: WorkspaceCleanupLateSettlementCandidate
) => WorkspaceCleanupLateSettlementReporter

export function createPostBatchLateSettlementReporter({
  skippedAncestors,
  failedCandidates,
  provisionallyBlocked,
  removeCandidates,
  removalTimeoutMs,
  removalSettlementGraceMs,
  reportResult,
  onRowStarted
}: {
  skippedAncestors: readonly SkippedWorkspaceCleanupAncestor[]
  failedCandidates: readonly WorkspaceCleanupCandidate[]
  provisionallyBlocked: ReadonlySet<WorkspaceCleanupCandidate>
  removeCandidates: WorkspaceCleanupRemoveCandidates
  removalTimeoutMs: number
  removalSettlementGraceMs: number
  reportResult: PostBatchLateSettlementResultReporter
  /** Fires when an unblocked ancestor's automatic delete starts, so its row starts a new generation. */
  onRowStarted?: (candidate: WorkspaceCleanupCandidate) => void
}): PostBatchLateSettlementReporterSelector {
  // Detached IPC may outlive the dialog; retain unresolved blockers/skips, never completed result arrays.
  const retainedSkippedAncestors = skippedAncestors
    .filter((entry) => entry.provisional)
    .map((entry) => ({ ...entry, failure: { ...entry.failure } }))
  const retainedCandidates = failedCandidates.filter(
    (candidate) =>
      provisionallyBlocked.has(candidate) &&
      retainedSkippedAncestors.some(
        (entry) =>
          getWorkspaceCleanupCandidateIdentity(entry.candidate) ===
            getWorkspaceCleanupCandidateIdentity(candidate) ||
          isStrictWorkspaceCleanupDescendant(entry.candidate, candidate)
      )
  )
  const state: PostBatchLateSettlementState = {
    skippedAncestors: retainedSkippedAncestors,
    failedCandidates: retainedCandidates,
    failures: retainedSkippedAncestors.map((entry) => entry.failure),
    supersededTimeouts: new WeakSet(),
    provisionallyBlocked: new Set(retainedCandidates),
    removeCandidates,
    removalTimeoutMs,
    removalSettlementGraceMs,
    onRowStarted
  }
  let reconcileChain: Promise<void> = Promise.resolve()
  const reportLateSettlement: WorkspaceCleanupLateSettlementReporter = (candidate, result) => {
    // Queue reconciliation before synchronous reporting so presentation errors cannot suppress ancestor retries.
    reconcileChain = reconcileChain
      .then(async () => {
        const reconciled = await reconcilePostBatchLateSettlement(
          state,
          candidate,
          result,
          reportLateSettlement
        )
        const failures = reconciled.result.failures.filter(
          (failure) => !state.supersededTimeouts.has(failure)
        )
        if (reconciled.result.removedIds.length > 0 || failures.length > 0) {
          reportResult({ ...reconciled.result, failures }, reconciled.pendingSettlementFailures)
        }
      })
      .catch((error: unknown) => {
        console.error('Workspace cleanup post-batch late settlement failed', error)
      })
    reportResult(result)
  }
  const retainedCandidateIdentities = new Set(
    retainedCandidates.map((candidate) => getWorkspaceCleanupCandidateIdentity(candidate))
  )
  const reportWithoutReconciliation: WorkspaceCleanupLateSettlementReporter = (
    _candidate,
    result
  ) => {
    reportResult(result)
  }
  return (candidate) =>
    retainedCandidateIdentities.has(getWorkspaceCleanupCandidateIdentity(candidate))
      ? reportLateSettlement
      : reportWithoutReconciliation
}

async function reconcilePostBatchLateSettlement(
  state: PostBatchLateSettlementState,
  settledCandidateIdentity: WorkspaceCleanupLateSettlementCandidate,
  lateResult: WorkspaceCleanupRemoveResult,
  reportLateSettlement: WorkspaceCleanupLateSettlementReporter
): Promise<{
  result: WorkspaceCleanupRemoveResult
  pendingSettlementFailures?: ReadonlySet<WorkspaceCleanupFailure>
}> {
  const settledIdentity = getWorkspaceCleanupCandidateIdentity(settledCandidateIdentity)
  const settledCandidate = state.failedCandidates.find(
    (candidate) => getWorkspaceCleanupCandidateIdentity(candidate) === settledIdentity
  )
  if (settledCandidate) {
    state.provisionallyBlocked.delete(settledCandidate)
    if (lateResult.failures.length === 0 && lateResult.removedIds.length > 0) {
      removeArrayEntry(state.failedCandidates, settledCandidate)
    }
  }

  const removedIds: string[] = []
  const removedIdentities: string[] = []
  const lateFailures: WorkspaceCleanupFailure[] = []
  const pendingSettlementFailures = new Set<WorkspaceCleanupFailure>()
  const findBlockingDescendants = (
    candidate: WorkspaceCleanupCandidate
  ): WorkspaceCleanupCandidate[] =>
    state.failedCandidates.filter((failedCandidate) =>
      isStrictWorkspaceCleanupDescendant(candidate, failedCandidate)
    )

  const { unblocked, updatedFailures } = reclassifySkippedWorkspaceCleanupAncestors({
    skippedAncestors: state.skippedAncestors,
    findBlockingDescendants,
    provisionallyBlocked: state.provisionallyBlocked,
    failedCandidates: state.failedCandidates,
    failures: state.failures
  })
  lateFailures.push(...updatedFailures)

  // Retry deepest descendants first so failed parents block ancestors before their retries.
  unblocked.sort((a, b) => b.path.length - a.path.length)
  for (const ancestor of unblocked) {
    const blockers = findBlockingDescendants(ancestor)
    if (blockers.length > 0) {
      const provisional = blockers.every((blocker) => state.provisionallyBlocked.has(blocker))
      const failure: WorkspaceCleanupFailure = {
        worktreeId: ancestor.worktreeId,
        executionHostId: getWorkspaceCleanupCandidateHostId(ancestor),
        displayName: ancestor.displayName,
        provisional,
        message: getSkippedAncestorMessage(provisional)
      }
      if (provisional) {
        state.provisionallyBlocked.add(ancestor)
      }
      state.failedCandidates.push(ancestor)
      state.skippedAncestors.push({ candidate: ancestor, failure, provisional })
      state.failures.push(failure)
      lateFailures.push(failure)
      continue
    }

    const removeCandidates = state.removeCandidates
    if (!removeCandidates) {
      continue
    }
    let removal: Promise<WorkspaceCleanupRemoveResult>
    try {
      state.onRowStarted?.(ancestor)
      removal = removeCandidates([ancestor.worktreeId], {
        approvedCandidates: [ancestor]
      })
    } catch (error: unknown) {
      state.failedCandidates.push(ancestor)
      lateFailures.push({
        worktreeId: ancestor.worktreeId,
        executionHostId: getWorkspaceCleanupCandidateHostId(ancestor),
        displayName: ancestor.displayName,
        message: error instanceof Error ? error.message : String(error)
      })
      continue
    }
    const outcome = await waitForWorkspaceCleanupRemovalWithTimeout(
      removal,
      state.removalTimeoutMs,
      state.removalSettlementGraceMs
    )
    if (outcome.status === 'unresolved') {
      const timeoutFailure = getWorkspaceCleanupTimeoutFailure(ancestor)
      state.failedCandidates.push(ancestor)
      state.provisionallyBlocked.add(ancestor)
      lateFailures.push(timeoutFailure)
      pendingSettlementFailures.add(timeoutFailure)
      const tracker = trackWorkspaceCleanupLateSettlement(outcome.settlement, ancestor, () => {})
      tracker.detach((candidate, result) => {
        // This result can reach Browse before an accumulated timeout from the same retry.
        state.supersededTimeouts.add(timeoutFailure)
        reportLateSettlement(candidate, result)
      })
      continue
    }
    const result =
      outcome.status === 'fulfilled'
        ? outcome.result
        : {
            removedIds: [],
            removedIdentities: [],
            failures: [
              {
                worktreeId: ancestor.worktreeId,
                executionHostId: getWorkspaceCleanupCandidateHostId(ancestor),
                displayName: ancestor.displayName,
                message:
                  outcome.error instanceof Error ? outcome.error.message : String(outcome.error)
              }
            ]
          }
    removedIds.push(...result.removedIds)
    removedIdentities.push(...(result.removedIdentities ?? []))
    if (result.failures.length > 0 || result.removedIds.length === 0) {
      state.failedCandidates.push(ancestor)
      lateFailures.push(...result.failures)
    }
  }

  releaseSettledPostBatchState(state)
  return {
    result: { removedIds, removedIdentities, failures: lateFailures },
    pendingSettlementFailures:
      pendingSettlementFailures.size > 0 ? pendingSettlementFailures : undefined
  }
}

function releaseSettledPostBatchState(state: PostBatchLateSettlementState): void {
  if (state.skippedAncestors.some((entry) => entry.provisional)) {
    return
  }
  // Once ancestor state cannot change, remaining settlements report independently without retaining batch/candidate state.
  state.skippedAncestors.length = 0
  state.failedCandidates.length = 0
  state.failures.length = 0
  state.provisionallyBlocked.clear()
  state.removeCandidates = null
  state.onRowStarted = undefined
}

function removeArrayEntry<T>(entries: T[], entry: T): void {
  const index = entries.indexOf(entry)
  if (index !== -1) {
    entries.splice(index, 1)
  }
}
