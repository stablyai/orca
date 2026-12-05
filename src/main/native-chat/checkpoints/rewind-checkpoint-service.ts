import { waitForPromiseWithSignal } from '../../../shared/concurrency/abort-signal-reason'
import type { AgentSessionRewindCheckpointAvailability } from '../../../shared/agent-session/lifecycle/rewind/agent-session-rewind'
import type { AgentSessionRewindReason } from '../../../shared/agent-session/lifecycle/rewind/agent-session-rewind-reasons'
import type { StructuredAgentSessionLogger } from '../agent-session-wire/host/structured-agent-session-logger'
import type { CheckpointGitTarget } from './git-checkpoint-env'
import {
  isGitCheckpointRepository,
  resolveCheckpointGitCommonDir
} from './git-checkpoint-repo-probe'
import { captureGitCheckpoint } from './git-checkpoint-capture'
import { copyGitCheckpointRefIfUnchanged, hasGitCheckpointRef } from './git-checkpoint-restore'
import {
  ADMISSION_CAP_ROWS_PER_SESSION,
  BASELINE_CAPTURE_BUDGET_MS,
  checkpointScopeRefPrefix,
  CheckpointTimeoutTracker,
  CLEANUP_TIMEOUT_MS,
  combineCheckpointSignals,
  isCheckpointTimeoutError,
  turnCheckpointRef,
  unavailableReasonForCheckpointStatus,
  workspaceLockKey,
  WorkspaceLockMap,
  type RewindCheckpointWorkspaceBusyCheck,
  type RewindFileRestoreOutcome
} from './rewind-checkpoint-budget'
import { RewindCheckpointCleaner } from './rewind-checkpoint-cleaner'
import { executeRewindCheckpointRestore } from './rewind-checkpoint-restore-transaction'
import type { RewindCheckpointRow, RewindCheckpointStorage } from './rewind-checkpoint-storage'

export {
  checkpointScopeRefPrefix,
  turnCheckpointRef,
  type RewindCheckpointWorkspaceBusyCheck,
  type RewindFileRestoreOutcome
}

export class RewindCheckpointService {
  private readonly workspaceLocks = new WorkspaceLockMap()
  private readonly timeouts = new CheckpointTimeoutTracker()
  private readonly cleaner: RewindCheckpointCleaner

  constructor(
    private readonly storage: RewindCheckpointStorage,
    private readonly logger: StructuredAgentSessionLogger,
    private readonly now: () => number = () => Date.now()
  ) {
    this.cleaner = new RewindCheckpointCleaner(storage, this.workspaceLocks, logger, now)
  }

  private async saveRow(row: RewindCheckpointRow, signal?: AbortSignal): Promise<boolean> {
    if (this.storage.readOnly || this.storage.isClosed || signal?.aborted) {
      return false
    }
    try {
      const write = this.storage.write({ kind: 'upsert', row })
      await (signal ? waitForPromiseWithSignal(write, signal) : write)
      return true
    } catch (error) {
      if (signal?.aborted) {
        return false
      }
      this.logger.warn('saving rewind checkpoint metadata failed', {
        scope: 'rewind-checkpoint-save',
        sessionId: row.sessionId,
        itemId: row.itemId,
        error
      })
      return false
    }
  }

  /** Capture a pre-turn baseline snapshot under a 5 s total budget (including count + lock wait); never throws. */
  async captureTurnBaseline(input: {
    sessionId: string
    itemId: string
    cwd: string
    wslDistro: string | null
    signal?: AbortSignal
  }): Promise<void> {
    if (this.storage.readOnly || this.storage.isClosed || input.signal?.aborted) {
      return
    }
    const budget = combineCheckpointSignals(input.signal, BASELINE_CAPTURE_BUDGET_MS)
    const checkpointRef = turnCheckpointRef(input.sessionId, input.itemId)
    const lockKey = workspaceLockKey(input.cwd, input.wslDistro)
    const now = this.now()
    const baseRow: Omit<RewindCheckpointRow, 'status'> = {
      sessionId: input.sessionId,
      itemId: input.itemId,
      checkpointRef,
      cwd: input.cwd,
      wslDistro: input.wslDistro,
      gitCommonDir: null,
      capturedAt: now
    }
    try {
      const existingCount = await this.storage
        .read({ kind: 'count-session', sessionId: input.sessionId }, budget.signal)
        .catch(() => 0)
      if (budget.signal.aborted) {
        return
      }
      if (existingCount >= ADMISSION_CAP_ROWS_PER_SESSION) {
        this.cleaner.scheduleExcessPrune(input.sessionId)
        return
      }
      if (this.timeouts.shouldSkip(lockKey, now)) {
        this.logger.warn('skipping rewind baseline after repeated capture timeouts', {
          scope: 'rewind-checkpoint-capture',
          sessionId: input.sessionId,
          cwd: input.cwd
        })
        void this.saveRow({ ...baseRow, status: 'error' }).finally(() =>
          this.cleaner.scheduleExcessPrune(input.sessionId)
        )
        return
      }
      await this.workspaceLocks.run(
        input.cwd,
        input.wslDistro,
        async () => {
          if (budget.signal.aborted) {
            throw budget.signal.reason
          }
          const target: CheckpointGitTarget = {
            cwd: input.cwd,
            wslDistro: input.wslDistro,
            signal: budget.signal,
            timeoutMs: BASELINE_CAPTURE_BUDGET_MS
          }
          if (!(await isGitCheckpointRepository(target))) {
            await this.saveRow({ ...baseRow, status: 'missing' }, budget.signal)
            return
          }
          baseRow.gitCommonDir = await resolveCheckpointGitCommonDir(target).catch(() => null)
          // Persist capture ownership with gitCommonDir BEFORE publishing any Git ref, separate from deleting debt.
          if (!(await this.saveRow({ ...baseRow, status: 'capturing' }, budget.signal))) {
            return
          }
          const latest = await this.storage
            .read(
              {
                kind: 'latest-ready',
                sessionId: input.sessionId,
                cwd: input.cwd,
                wslDistro: input.wslDistro
              },
              budget.signal
            )
            .catch(() => null)
          if (
            latest &&
            latest.checkpointRef !== checkpointRef &&
            (await copyGitCheckpointRefIfUnchanged(
              target,
              latest.checkpointRef,
              checkpointRef
            ).catch(() => false))
          ) {
            this.timeouts.clear(lockKey)
            await this.saveRow(
              {
                ...baseRow,
                gitCommonDir: latest.gitCommonDir ?? baseRow.gitCommonDir,
                status: 'ready'
              },
              budget.signal
            )
            return
          }
          const captured = await captureGitCheckpoint(target, checkpointRef)
          this.timeouts.clear(lockKey)
          await this.saveRow(
            {
              ...baseRow,
              gitCommonDir: captured.gitCommonDir ?? baseRow.gitCommonDir,
              status: 'ready'
            },
            budget.signal
          )
        },
        budget.signal
      )
      this.cleaner.scheduleExcessPrune(input.sessionId)
    } catch (error) {
      if (input.signal?.aborted && !budget.timedOut()) {
        return
      }
      if (budget.timedOut() || isCheckpointTimeoutError(error)) {
        this.timeouts.noteTimeout(lockKey, this.now())
      } else {
        this.timeouts.clear(lockKey)
      }
      this.logger.warn('capturing pre-turn rewind checkpoint failed', {
        scope: 'rewind-checkpoint-capture',
        sessionId: input.sessionId,
        itemId: input.itemId,
        timedOut: budget.timedOut(),
        error
      })
      // Never block prompt delivery past the capture budget waiting on bulk SQLite writes.
      void this.saveRow({ ...baseRow, status: 'error' }).finally(() =>
        this.cleaner.scheduleExcessPrune(input.sessionId)
      )
    } finally {
      budget.cleanup()
    }
  }

  /** Read-only check called when the rewind dialog opens; honors `signal` to stop abandoned work. */
  async checkRewindCheckpoint(input: {
    sessionId: string
    itemId: string
    isWorkspaceBusy: RewindCheckpointWorkspaceBusyCheck
    signal?: AbortSignal
  }): Promise<AgentSessionRewindCheckpointAvailability> {
    if (this.storage.isClosed || input.signal?.aborted) {
      return { canRestoreFiles: false, reason: 'checkpoint-unavailable' }
    }
    const row = await this.storage
      .read({ kind: 'lookup', sessionId: input.sessionId, itemId: input.itemId }, input.signal)
      .catch(() => null)
    if (input.signal?.aborted) {
      return { canRestoreFiles: false, reason: 'checkpoint-unavailable' }
    }
    if (!row) {
      return { canRestoreFiles: false, reason: 'no-checkpoint' }
    }
    if (row.status !== 'ready') {
      return { canRestoreFiles: false, reason: unavailableReasonForCheckpointStatus(row.status) }
    }
    if (await input.isWorkspaceBusy(row.cwd, row.wslDistro, input.sessionId, input.signal)) {
      return { canRestoreFiles: false, reason: 'workspace-busy' }
    }
    if (input.signal?.aborted) {
      return { canRestoreFiles: false, reason: 'checkpoint-unavailable' }
    }
    const exists = await hasGitCheckpointRef(
      {
        cwd: row.cwd,
        wslDistro: row.wslDistro,
        ...(input.signal ? { signal: input.signal } : {}),
        timeoutMs: CLEANUP_TIMEOUT_MS
      },
      row.checkpointRef
    ).catch(() => false)
    return exists
      ? { canRestoreFiles: true }
      : { canRestoreFiles: false, reason: 'checkpoint-unavailable' }
  }

  /** Preflight check before provider rollback: verifies checkpoint and idle workspace. */
  async preflightRestoreForRewind(input: {
    sessionId: string
    itemId: string
    isWorkspaceBusy: RewindCheckpointWorkspaceBusyCheck
  }): Promise<AgentSessionRewindReason | null> {
    const availability = await this.checkRewindCheckpoint(input)
    if (availability.canRestoreFiles) {
      return null
    }
    return availability.reason === 'workspace-busy' ? 'workspace-busy' : 'checkpoint-unavailable'
  }

  hasActiveRestore = () => this.workspaceLocks.hasActiveRestore()

  waitForWorkspaceRestore = (cwd: string, wslDistro: string | null, signal?: AbortSignal) =>
    this.workspaceLocks.waitForActiveRestore(cwd, wslDistro, signal)

  /** Restore disk to `itemId`'s checkpoint under the workspace lock, rolling back on error. */
  async restoreForRewind(input: {
    sessionId: string
    itemId: string
    operationId: string
    isWorkspaceBusy: RewindCheckpointWorkspaceBusyCheck
  }): Promise<RewindFileRestoreOutcome> {
    if (this.storage.isClosed) {
      return { ok: false, reason: 'checkpoint-unavailable' }
    }
    const row = await this.storage
      .read({ kind: 'lookup', sessionId: input.sessionId, itemId: input.itemId })
      .catch(() => null)
    if (!row || row.status !== 'ready') {
      return { ok: false, reason: 'checkpoint-unavailable' }
    }
    return this.workspaceLocks.runRestore(row.cwd, row.wslDistro, () =>
      executeRewindCheckpointRestore({ ...input, row, logger: this.logger })
    )
  }

  pruneAfterRewind = (sessionId: string, removedItemIds: readonly string[]) =>
    this.cleaner.pruneAfterRewind(sessionId, removedItemIds)

  deleteSessionCheckpoints = (sessionId: string) => this.cleaner.deleteSessionCheckpoints(sessionId)

  drainDeletingCheckpoints = () => this.cleaner.drainDeletingCheckpoints()
}
