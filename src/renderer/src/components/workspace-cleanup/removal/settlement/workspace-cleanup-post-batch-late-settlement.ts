import type { WorkspaceCleanupCandidate } from '../../../../../../shared/workspace-cleanup/workspace-cleanup'
import type {
  WorkspaceCleanupFailure,
  WorkspaceCleanupRemoveOptions,
  WorkspaceCleanupRemoveResult
} from '@/store/slices/workspace-cleanup/workspace-cleanup-removal'
import {
  getSkippedAncestorMessage,
  getWorkspaceCleanupCandidatePathKey,
  hasStrictWorkspaceCleanupAncestorIn,
  WorkspaceCleanupBlockerIndex,
  type SkippedWorkspaceCleanupAncestor
} from './workspace-cleanup-ancestor-skips'
import {
  getWorkspaceCleanupTimeoutFailure,
  trackWorkspaceCleanupLateSettlement,
  waitForWorkspaceCleanupRemovalWithTimeout,
  type WorkspaceCleanupLateSettlementCandidate,
  type WorkspaceCleanupLateSettlementReporter
} from './workspace-cleanup-removal-settlement'
import { reportsWorkspaceCleanupRemoval as reportsRemoved } from './workspace-cleanup-removal-evidence'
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
  blockerIndex: WorkspaceCleanupBlockerIndex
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
  failedCandidates: Iterable<WorkspaceCleanupCandidate>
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
  const retainedAncestorIdentities = new Set(
    retainedSkippedAncestors.map((entry) => getWorkspaceCleanupCandidateIdentity(entry.candidate))
  )
  const retainedAncestorPathKeys = new Set(
    retainedSkippedAncestors.map((entry) => getWorkspaceCleanupCandidatePathKey(entry.candidate))
  )
  const blockerIndex = new WorkspaceCleanupBlockerIndex()
  const retainedProvisionallyBlocked = new Set<WorkspaceCleanupCandidate>()
  const retainedCandidateIdentities = new Set<string>()
  if (retainedSkippedAncestors.length > 0) {
    for (const candidate of failedCandidates) {
      if (!provisionallyBlocked.has(candidate)) {
        continue
      }
      const identity = getWorkspaceCleanupCandidateIdentity(candidate)
      if (
        retainedAncestorIdentities.has(identity) ||
        hasStrictWorkspaceCleanupAncestorIn(candidate, retainedAncestorPathKeys)
      ) {
        blockerIndex.add(candidate)
        retainedProvisionallyBlocked.add(candidate)
        retainedCandidateIdentities.add(identity)
      }
    }
  }
  const state: PostBatchLateSettlementState = {
    skippedAncestors: retainedSkippedAncestors,
    blockerIndex,
    failures: retainedSkippedAncestors.map((entry) => entry.failure),
    supersededTimeouts: new WeakSet(),
    provisionallyBlocked: retainedProvisionallyBlocked,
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
        if (
          reconciled.result.removedIds.length > 0 ||
          failures.length > 0 ||
          (reconciled.result.supersededIdentities?.length ?? 0) > 0
        ) {
          reportResult({ ...reconciled.result, failures }, reconciled.pendingSettlementFailures)
        }
      })
      .catch((error: unknown) => {
        console.error('Workspace cleanup post-batch late settlement failed', error)
      })
    reportResult(result)
  }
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
  const settledCandidate = state.blockerIndex.findByIdentity(settledIdentity)
  if (settledCandidate) {
    state.provisionallyBlocked.delete(settledCandidate)
    // Release ancestors only on host-qualified removal evidence; a superseded row reports no failure either.
    if (reportsRemoved(lateResult, settledCandidate)) {
      state.blockerIndex.remove(settledCandidate)
    }
  }

  const removedIds: string[] = []
  const removedIdentities: string[] = []
  const supersededIdentities: string[] = []
  const lateFailures: WorkspaceCleanupFailure[] = []
  const pendingSettlementFailures = new Set<WorkspaceCleanupFailure>()

  const { unblocked, updatedFailures } = reclassifySkippedWorkspaceCleanupAncestors({
    skippedAncestors: state.skippedAncestors,
    blockerIndex: state.blockerIndex,
    provisionallyBlocked: state.provisionallyBlocked,
    failures: state.failures
  })
  lateFailures.push(...updatedFailures)

  // Retry deepest descendants first so failed parents block ancestors before their retries.
  unblocked.sort((a, b) => b.path.length - a.path.length)
  for (const ancestor of unblocked) {
    const blockers = state.blockerIndex.findBlockingDescendants(ancestor)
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
      state.blockerIndex.add(ancestor)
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
      state.blockerIndex.add(ancestor)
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
      state.blockerIndex.add(ancestor)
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
    supersededIdentities.push(...(result.supersededIdentities ?? []))
    lateFailures.push(...result.failures)
    if (!reportsRemoved(result, ancestor)) {
      // Failed or superseded: the checkout may remain, so outer ancestors stay blocked.
      state.blockerIndex.add(ancestor)
    }
  }

  releaseSettledPostBatchState(state)
  return {
    result: {
      removedIds,
      removedIdentities,
      failures: lateFailures,
      ...(supersededIdentities.length > 0 ? { supersededIdentities } : {})
    },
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
  state.blockerIndex.clear()
  state.failures.length = 0
  state.provisionallyBlocked.clear()
  state.removeCandidates = null
  state.onRowStarted = undefined
}
