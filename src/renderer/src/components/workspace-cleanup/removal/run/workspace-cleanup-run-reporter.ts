import type {
  WorkspaceCleanupFailure,
  WorkspaceCleanupRemoveResult
} from '@/store/slices/workspace-cleanup/workspace-cleanup-removal'
import { translate } from '@/i18n/i18n'
import type { WorkspaceCleanupCandidate } from '../../../../../../shared/workspace-cleanup/workspace-cleanup'
import {
  getWorkspaceCleanupCandidateIdentity,
  getWorkspaceCleanupHostIdentity
} from '../../../../../../shared/workspace-cleanup/workspace-cleanup-host-identity'
import {
  useWorkspaceCleanupRunStore,
  type WorkspaceCleanupRunAttempts
} from './workspace-cleanup-run-store'

// A timed-out delete that never reports back would hold the run open forever.
export const WORKSPACE_CLEANUP_PROVISIONAL_CEILING_MS = 5 * 60_000

export function getWorkspaceCleanupFailureIdentity(
  failure: Pick<WorkspaceCleanupFailure, 'worktreeId' | 'executionHostId'>
): string {
  return failure.executionHostId
    ? getWorkspaceCleanupHostIdentity(failure.executionHostId, failure.worktreeId)
    : getWorkspaceCleanupCandidateIdentity({ worktreeId: failure.worktreeId })
}

/** Bridges one batch's callbacks to its run; each write is fenced by run id and row attempt. */
export function createWorkspaceCleanupRunReporter(started: {
  runId: number
  attempts: WorkspaceCleanupRunAttempts
}): {
  onRowStarted: (candidate: WorkspaceCleanupCandidate) => void
  onRowRemoved: (candidate: WorkspaceCleanupCandidate) => void
  onRowKept: (candidate: WorkspaceCleanupCandidate) => void
  onRowFailed: (failure: WorkspaceCleanupFailure) => void
  onResult: (result: WorkspaceCleanupRemoveResult) => void
  onLateResult: (result: WorkspaceCleanupRemoveResult) => void
  onError: (error?: unknown) => void
} {
  const { runId, attempts } = started
  const store = (): ReturnType<typeof useWorkspaceCleanupRunStore.getState> =>
    useWorkspaceCleanupRunStore.getState()
  // A physical retry starts a new generation. Its timer and provisional reports cannot reopen a settled failure.
  const generations = new Map<string, number>()
  const expiryTimers = new Map<string, number>()
  const settledFailures = new Set<string>()
  const nextGeneration = (identity: string): void => {
    const timer = expiryTimers.get(identity)
    if (timer !== undefined) {
      window.clearTimeout(timer)
      expiryTimers.delete(identity)
    }
    settledFailures.delete(identity)
    generations.set(identity, (generations.get(identity) ?? 0) + 1)
  }
  const scheduleProvisionalExpiry = (identity: string): void => {
    const generation = generations.get(identity) ?? 0
    const timer = window.setTimeout(() => {
      expiryTimers.delete(identity)
      if ((generations.get(identity) ?? 0) !== generation) {
        return
      }
      settledFailures.add(identity)
      store().expireProvisionalRow(
        runId,
        attempts,
        identity,
        translate(
          'components.workspace.cleanup.deleting.unconfirmed',
          "Couldn't confirm this was deleted. Refresh to check."
        )
      )
    }, WORKSPACE_CLEANUP_PROVISIONAL_CEILING_MS)
    expiryTimers.set(identity, timer)
  }
  const settle = (failure: WorkspaceCleanupFailure): void => {
    const identity = getWorkspaceCleanupFailureIdentity(failure)
    if (!failure.provisional) {
      nextGeneration(identity)
      settledFailures.add(identity)
      store().markRowFailed(runId, attempts, identity, failure)
      return
    }
    if (expiryTimers.has(identity) || settledFailures.has(identity)) {
      return
    }
    store().markRowProvisional(runId, attempts, identity)
    scheduleProvisionalExpiry(identity)
  }
  const applyResult = (
    result: WorkspaceCleanupRemoveResult,
    options?: { settleUnfinished?: boolean }
  ): void => {
    const keptIdentities: string[] = []
    for (const kept of result.keptReplacementFolders ?? []) {
      const identity = getWorkspaceCleanupFailureIdentity(kept)
      nextGeneration(identity)
      settledFailures.add(identity)
      keptIdentities.push(identity)
    }
    const failedByIdentity = new Map<string, WorkspaceCleanupFailure>()
    const provisionalIdentities = new Set<string>()
    for (const failure of result.failures) {
      const identity = getWorkspaceCleanupFailureIdentity(failure)
      if (!failure.provisional) {
        nextGeneration(identity)
        settledFailures.add(identity)
        provisionalIdentities.delete(identity)
        failedByIdentity.set(identity, failure)
        continue
      }
      if (expiryTimers.has(identity) || settledFailures.has(identity)) {
        continue
      }
      provisionalIdentities.add(identity)
      scheduleProvisionalExpiry(identity)
    }
    store().applyBatchResult(runId, attempts, {
      deletedIdentities: result.removedIdentities,
      keptIdentities,
      failedByIdentity,
      provisionalIdentities,
      settleUnfinished: options?.settleUnfinished
    })
  }
  return {
    onRowStarted: (candidate) => {
      const identity = getWorkspaceCleanupCandidateIdentity(candidate)
      nextGeneration(identity)
      store().markRowDeleting(runId, attempts, identity)
    },
    onRowRemoved: (candidate) => {
      const identity = getWorkspaceCleanupCandidateIdentity(candidate)
      nextGeneration(identity)
      settledFailures.add(identity)
      store().markRowsDeleted(runId, attempts, [identity])
    },
    onRowKept: (candidate) => {
      const identity = getWorkspaceCleanupCandidateIdentity(candidate)
      nextGeneration(identity)
      settledFailures.add(identity)
      store().markRowsKept(runId, attempts, [identity])
    },
    onRowFailed: settle,
    onResult: (result) => applyResult(result, { settleUnfinished: true }),
    onLateResult: (result) => applyResult(result),
    onError: (error) => {
      const run = store().run
      // A batch that owns its whole run just goes away; a retry fails only its own row.
      const ownsWholeRun =
        run?.id === runId &&
        run.rows.length === attempts.size &&
        run.rows.every((row) => attempts.get(row.identity) === row.attempt)
      if (ownsWholeRun) {
        store().dismissRun(runId)
        return
      }
      if (!run || run.id !== runId) {
        return
      }
      const message = error instanceof Error ? error.message : String(error ?? '')
      const failedByIdentity = new Map<string, WorkspaceCleanupFailure>()
      for (const row of run.rows) {
        if (attempts.get(row.identity) === row.attempt) {
          failedByIdentity.set(row.identity, {
            worktreeId: row.candidate.worktreeId,
            displayName: row.candidate.displayName,
            message
          })
        }
      }
      store().applyBatchResult(runId, attempts, { failedByIdentity })
    }
  }
}
