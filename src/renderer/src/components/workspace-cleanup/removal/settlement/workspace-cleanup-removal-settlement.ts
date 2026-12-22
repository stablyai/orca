import type { WorkspaceCleanupCandidate } from '../../../../../../shared/workspace-cleanup/workspace-cleanup'
import type {
  WorkspaceCleanupFailure,
  WorkspaceCleanupRemoveResult
} from '@/store/slices/workspace-cleanup/workspace-cleanup-removal'
import { translate } from '@/i18n/i18n'
import { getWorkspaceCleanupCandidateHostId } from '../../../../../../shared/workspace-cleanup/workspace-cleanup-host-identity'

export type RemovedWorkspaceRows = Pick<
  WorkspaceCleanupRemoveResult,
  'removedIds' | 'removedIdentities' | 'removalGuards'
>

export function appendRemovedWorkspaceRows(
  batch: RemovedWorkspaceRows,
  rows: RemovedWorkspaceRows
): void {
  batch.removedIds.push(...rows.removedIds)
  batch.removedIdentities.push(...(rows.removedIdentities ?? []))
  if (rows.removalGuards) {
    batch.removalGuards ??= new Map()
    for (const [identity, current] of rows.removalGuards) {
      batch.removalGuards.set(identity, current)
    }
  }
}

export type WorkspaceCleanupRemovalSettlement =
  | { status: 'fulfilled'; result: WorkspaceCleanupRemoveResult }
  | { status: 'rejected'; error: unknown }

export type WorkspaceCleanupRemovalWaitResult =
  | WorkspaceCleanupRemovalSettlement
  | { status: 'unresolved'; settlement: Promise<WorkspaceCleanupRemovalSettlement> }

export type WorkspaceCleanupLateSettlementCandidate = Pick<
  WorkspaceCleanupCandidate,
  'worktreeId' | 'displayName' | 'connectionId' | 'executionHostId'
>

export type WorkspaceCleanupLateSettlementReporter = (
  candidate: WorkspaceCleanupLateSettlementCandidate,
  result: WorkspaceCleanupRemoveResult
) => void

export type WorkspaceCleanupLateSettlementTracker = {
  candidate: WorkspaceCleanupLateSettlementCandidate
  detach: (reportAfterBatchResult?: WorkspaceCleanupLateSettlementReporter) => void
}

export async function waitForWorkspaceCleanupRemovalWithTimeout(
  promise: Promise<WorkspaceCleanupRemoveResult>,
  timeoutMs: number,
  settlementGraceMs: number
): Promise<WorkspaceCleanupRemovalWaitResult> {
  const settlement = toWorkspaceCleanupRemovalSettlement(promise)
  if (timeoutMs <= 0 || !Number.isFinite(timeoutMs)) {
    return settlement
  }

  // Timeout cannot cancel IPC; a grace window keeps deadline-racing settlement authoritative.
  const graceMs =
    settlementGraceMs > 0 && Number.isFinite(settlementGraceMs) ? settlementGraceMs : 0
  const outcome = await pollWorkspaceCleanupRemoval(settlement, timeoutMs + graceMs)
  return outcome.status === 'unresolved' ? { status: 'unresolved', settlement } : outcome
}

export function getWorkspaceCleanupTimeoutFailure(
  candidate: WorkspaceCleanupCandidate
): WorkspaceCleanupFailure {
  return {
    worktreeId: candidate.worktreeId,
    executionHostId: getWorkspaceCleanupCandidateHostId(candidate),
    displayName: candidate.displayName,
    provisional: true,
    message: translate(
      'auto.components.workspace.cleanup.backgroundRemoval.timedOut',
      'Removing {{value0}} is taking longer than expected. It will keep running in the background.',
      { value0: candidate.displayName }
    )
  }
}

export function trackWorkspaceCleanupLateSettlement(
  settlement: Promise<WorkspaceCleanupRemovalSettlement>,
  candidate: WorkspaceCleanupCandidate,
  reconcileBeforeBatchResult: (result: WorkspaceCleanupRemoveResult) => void
): WorkspaceCleanupLateSettlementTracker {
  const candidateIdentity: WorkspaceCleanupLateSettlementCandidate = {
    worktreeId: candidate.worktreeId,
    connectionId: candidate.connectionId,
    ...(candidate.executionHostId ? { executionHostId: candidate.executionHostId } : {}),
    displayName: candidate.displayName
  }
  const state: {
    active: boolean
    reconcile: ((result: WorkspaceCleanupRemoveResult) => void) | null
    report: WorkspaceCleanupLateSettlementReporter | null
  } = {
    active: true,
    reconcile: reconcileBeforeBatchResult,
    report: null
  }
  settlement
    .then((outcome) => {
      const reconcile = state.reconcile
      const report = state.report
      state.active = false
      state.reconcile = null
      state.report = null
      const result = toWorkspaceCleanupRemoveResult(candidateIdentity, outcome)
      if (reconcile) {
        reconcile(result)
        return
      }
      report?.(candidateIdentity, result)
    })
    .catch((error: unknown) => {
      console.error('Workspace cleanup late settlement reporting failed', error)
    })
  return {
    candidate: candidateIdentity,
    detach: (reportAfterBatchResult) => {
      if (!state.active) {
        return
      }
      // Hung settlement retains only compact identity/reporting, never candidates or batch reconciliation closures.
      state.reconcile = null
      state.report = reportAfterBatchResult ?? null
    }
  }
}

function toWorkspaceCleanupRemovalSettlement(
  promise: Promise<WorkspaceCleanupRemoveResult>
): Promise<WorkspaceCleanupRemovalSettlement> {
  return promise.then<WorkspaceCleanupRemovalSettlement, WorkspaceCleanupRemovalSettlement>(
    (result) => ({ status: 'fulfilled', result }),
    (error: unknown) => ({ status: 'rejected', error })
  )
}

export function createWorkspaceCleanupErrorFailure(
  candidate: WorkspaceCleanupLateSettlementCandidate & { branch?: string },
  error: unknown
): WorkspaceCleanupFailure {
  const errorText = error instanceof Error ? error.message : String(error)
  return {
    worktreeId: candidate.worktreeId,
    executionHostId: getWorkspaceCleanupCandidateHostId(candidate),
    displayName: candidate.displayName,
    ...(candidate.branch ? { branch: candidate.branch } : {}),
    rawError: errorText,
    message: errorText
  }
}

function toWorkspaceCleanupRemoveResult(
  candidate: WorkspaceCleanupLateSettlementCandidate,
  settlement: WorkspaceCleanupRemovalSettlement
): WorkspaceCleanupRemoveResult {
  if (settlement.status === 'fulfilled') {
    return settlement.result
  }
  return {
    removedIds: [],
    removedIdentities: [],
    failures: [createWorkspaceCleanupErrorFailure(candidate, settlement.error)]
  }
}

async function pollWorkspaceCleanupRemoval(
  settlement: Promise<WorkspaceCleanupRemovalSettlement>,
  timeoutMs: number
): Promise<WorkspaceCleanupRemovalSettlement | { status: 'unresolved' }> {
  let timeout: ReturnType<typeof setTimeout> | null = null
  try {
    return await Promise.race([
      settlement,
      new Promise<{ status: 'unresolved' }>((resolve) => {
        timeout = setTimeout(() => {
          resolve({ status: 'unresolved' })
        }, timeoutMs)
      })
    ])
  } finally {
    if (timeout) {
      clearTimeout(timeout)
    }
  }
}
