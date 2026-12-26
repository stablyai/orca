import { create } from 'zustand'
import type { WorkspaceCleanupCandidate } from '../../../../../../shared/workspace-cleanup/workspace-cleanup'
import { getWorkspaceCleanupCandidateIdentity } from '../../../../../../shared/workspace-cleanup/workspace-cleanup-host-identity'
import type { WorkspaceCleanupFailure } from '@/store/slices/workspace-cleanup/workspace-cleanup-removal'
import {
  createWorkspaceCleanupRunRow,
  failWorkspaceCleanupRunRow,
  getWorkspaceCleanupRunCounts,
  getWorkspaceCleanupRunPhase,
  isTerminalNonFailedRunStatus,
  updateOwnedWorkspaceCleanupRunRows,
  type WorkspaceCleanupRunCounts
} from './workspace-cleanup-run-transitions'

export { getWorkspaceCleanupRunCounts, getWorkspaceCleanupRunPhase, type WorkspaceCleanupRunCounts }

/** `provisional` is a timed-out delete whose real outcome has not arrived; it reads as still deleting. */
export type WorkspaceCleanupRunRowStatus =
  | 'waiting'
  | 'deleting'
  | 'provisional'
  | 'deleted'
  | 'kept'
  | 'failed'

export type WorkspaceCleanupRunRow = {
  identity: string
  candidate: WorkspaceCleanupCandidate
  status: WorkspaceCleanupRunRowStatus
  /** Host-qualified failure with its action facts (e.g. canDeleteAnyway); set only while failed. */
  failure: WorkspaceCleanupFailure | null
  /** Bumped by each retry; settlements for an earlier attempt of this row are dropped. */
  attempt: number
}

/** Identities a batch owns, each with the attempt it started; the batch may only write those. */
export type WorkspaceCleanupRunAttempts = ReadonlyMap<string, number>

export type WorkspaceCleanupRun = {
  /** Fences callbacks: a settlement from an older run or a dismissed one never touches this run. */
  id: number
  rows: readonly WorkspaceCleanupRunRow[]
}

type WorkspaceCleanupRunStore = {
  run: WorkspaceCleanupRun | null
  minimized: boolean
  setMinimized: (minimized: boolean) => void
  startRun: (candidates: readonly WorkspaceCleanupCandidate[]) => {
    runId: number
    attempts: WorkspaceCleanupRunAttempts
  }
  /** Puts one row back to deleting inside the current run, or starts a one-row run when none exists. */
  beginRowRetry: (candidate: WorkspaceCleanupCandidate) => {
    runId: number
    attempts: WorkspaceCleanupRunAttempts
  }
  markRowDeleting: (runId: number, attempts: WorkspaceCleanupRunAttempts, identity: string) => void
  markRowProvisional: (
    runId: number,
    attempts: WorkspaceCleanupRunAttempts,
    identity: string
  ) => void
  markRowsDeleted: (
    runId: number,
    attempts: WorkspaceCleanupRunAttempts,
    identities: readonly string[]
  ) => void
  markRowsKept: (
    runId: number,
    attempts: WorkspaceCleanupRunAttempts,
    identities: readonly string[]
  ) => void
  markRowFailed: (
    runId: number,
    attempts: WorkspaceCleanupRunAttempts,
    identity: string,
    failure: WorkspaceCleanupFailure
  ) => void
  /** Applies a batch settlement (deletions, kept folders, failures, provisionals, and unfinished rows) in one store pass. */
  applyBatchResult: (
    runId: number,
    attempts: WorkspaceCleanupRunAttempts,
    batch: {
      deletedIdentities?: readonly string[]
      keptIdentities?: readonly string[]
      failedByIdentity?: ReadonlyMap<string, WorkspaceCleanupFailure>
      provisionalIdentities?: ReadonlySet<string>
      settleUnfinished?: boolean
    }
  ) => void
  /** A waiting or deleting row left once its batch has reported can never finish; fail it. */
  settleUnfinishedRows: (runId: number, attempts: WorkspaceCleanupRunAttempts) => void
  /** Gives up waiting on one attempt's row whose outcome never arrived. */
  expireProvisionalRow: (
    runId: number,
    attempts: WorkspaceCleanupRunAttempts,
    identity: string,
    message: string
  ) => void
  dismissRun: (runId?: number) => void
}

let nextRunId = 0

const attemptsOf = (run: WorkspaceCleanupRun): WorkspaceCleanupRunAttempts =>
  new Map(run.rows.map((row) => [row.identity, row.attempt]))

/** One in-memory delete run: the dialog step, the corner card and the Settings nav all read it. */
export const useWorkspaceCleanupRunStore = create<WorkspaceCleanupRunStore>()((set, get) => {
  const markPending = (
    runId: number,
    attempts: WorkspaceCleanupRunAttempts,
    identity: string,
    status: 'deleting' | 'provisional'
  ): void =>
    set((state) =>
      updateOwnedWorkspaceCleanupRunRows(state, runId, attempts, new Set([identity]), (row) =>
        isTerminalNonFailedRunStatus(row.status) || row.status === status
          ? row
          : { ...row, status, failure: null }
      )
    )
  const markTerminal = (
    runId: number,
    attempts: WorkspaceCleanupRunAttempts,
    identities: readonly string[],
    status: 'deleted' | 'kept'
  ): void =>
    set((state) =>
      updateOwnedWorkspaceCleanupRunRows(state, runId, attempts, new Set(identities), (row) =>
        row.status === 'deleted' || row.status === status ? row : { ...row, status, failure: null }
      )
    )
  return {
    run: null,
    minimized: false,
    setMinimized: (minimized) =>
      set((state) => (state.run === null || state.minimized === minimized ? state : { minimized })),
    startRun: (candidates) => {
      nextRunId += 1
      const run = {
        id: nextRunId,
        rows: candidates.map((candidate) => createWorkspaceCleanupRunRow(candidate, 'waiting', 1))
      }
      set({ run, minimized: false })
      return { runId: run.id, attempts: attemptsOf(run) }
    },
    beginRowRetry: (candidate) => {
      const { run } = get()
      const identity = getWorkspaceCleanupCandidateIdentity(candidate)
      const existing = run?.rows.find((row) => row.identity === identity)
      if (run === null || !existing) {
        nextRunId += 1
        const fresh = {
          id: nextRunId,
          rows: [createWorkspaceCleanupRunRow(candidate, 'deleting', 1)]
        }
        set({ run: fresh, minimized: false })
        return { runId: fresh.id, attempts: attemptsOf(fresh) }
      }
      const next = {
        ...run,
        rows: run.rows.map((row) =>
          row === existing
            ? { ...row, status: 'deleting' as const, failure: null, attempt: row.attempt + 1 }
            : row
        )
      }
      set({ run: next })
      return { runId: next.id, attempts: new Map([[identity, existing.attempt + 1]]) }
    },
    markRowDeleting: (runId, attempts, identity) =>
      markPending(runId, attempts, identity, 'deleting'),
    markRowProvisional: (runId, attempts, identity) =>
      markPending(runId, attempts, identity, 'provisional'),
    markRowsDeleted: (runId, attempts, identities) =>
      markTerminal(runId, attempts, identities, 'deleted'),
    markRowsKept: (runId, attempts, identities) =>
      markTerminal(runId, attempts, identities, 'kept'),
    markRowFailed: (runId, attempts, identity, failure) =>
      set((state) =>
        updateOwnedWorkspaceCleanupRunRows(state, runId, attempts, new Set([identity]), (row) =>
          failWorkspaceCleanupRunRow(row, failure)
        )
      ),
    applyBatchResult: (
      runId,
      attempts,
      {
        deletedIdentities,
        keptIdentities,
        failedByIdentity,
        provisionalIdentities,
        settleUnfinished = false
      }
    ) =>
      set((state) => {
        const deletedSet = deletedIdentities?.length ? new Set(deletedIdentities) : null
        const keptSet = keptIdentities?.length ? new Set(keptIdentities) : null
        const hasFailures = Boolean(failedByIdentity?.size)
        const hasProvisional = Boolean(provisionalIdentities?.size)
        if (!deletedSet && !keptSet && !hasFailures && !hasProvisional && !settleUnfinished) {
          return state
        }
        return updateOwnedWorkspaceCleanupRunRows(state, runId, attempts, null, (row, identity) => {
          if (deletedSet?.has(identity)) {
            return row.status === 'deleted' ? row : { ...row, status: 'deleted', failure: null }
          }
          if (keptSet?.has(identity)) {
            return isTerminalNonFailedRunStatus(row.status)
              ? row
              : { ...row, status: 'kept', failure: null }
          }
          const failure = failedByIdentity?.get(identity)
          if (failure !== undefined) {
            return failWorkspaceCleanupRunRow(row, failure)
          }
          if (provisionalIdentities?.has(identity)) {
            return isTerminalNonFailedRunStatus(row.status) || row.status === 'provisional'
              ? row
              : { ...row, status: 'provisional', failure: null }
          }
          if (settleUnfinished && (row.status === 'waiting' || row.status === 'deleting')) {
            return { ...row, status: 'failed' }
          }
          return row
        })
      }),
    settleUnfinishedRows: (runId, attempts) =>
      set((state) =>
        updateOwnedWorkspaceCleanupRunRows(state, runId, attempts, null, (row) =>
          row.status === 'waiting' || row.status === 'deleting' ? { ...row, status: 'failed' } : row
        )
      ),
    expireProvisionalRow: (runId, attempts, identity, message) =>
      set((state) =>
        updateOwnedWorkspaceCleanupRunRows(state, runId, attempts, new Set([identity]), (row) =>
          row.status === 'provisional'
            ? {
                ...row,
                status: 'failed',
                failure: {
                  worktreeId: row.candidate.worktreeId,
                  displayName: row.candidate.displayName,
                  message
                }
              }
            : row
        )
      ),
    dismissRun: (runId) =>
      set((state) =>
        runId === undefined || state.run?.id === runId ? { run: null, minimized: false } : state
      )
  }
})
