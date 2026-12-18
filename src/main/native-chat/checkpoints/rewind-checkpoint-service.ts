import type { AgentSessionRewindCheckpointAvailability } from '../../../shared/agent-session/lifecycle/rewind/agent-session-rewind'
import type { AgentSessionRewindReason } from '../../../shared/agent-session/lifecycle/rewind/agent-session-rewind-reasons'
import type { StructuredAgentSessionLogger } from '../agent-session-wire/host/structured-agent-session-logger'
import { hasGitCheckpointRef } from './git-checkpoint-restore'
import {
  captureTurnBaseline,
  type CaptureTurnBaselineInput
} from './rewind-checkpoint-capture-baseline'
import { readTurnDiffBounds } from './rewind-checkpoint-turn-diff-bounds'
import {
  checkpointScopeRefPrefix,
  CheckpointTimeoutTracker,
  CLEANUP_TIMEOUT_MS,
  isWorkspaceRestoreWaitTimeoutError,
  turnCheckpointRef,
  unavailableReasonForCheckpointStatus,
  WorkspaceLockMap,
  type RewindCheckpointWorkspaceBusyCheck,
  type RewindFileRestoreOutcome
} from './rewind-checkpoint-budget'
import { saveRewindCheckpointRow } from './rewind-checkpoint-capture-transaction'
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

  private saveRow(row: RewindCheckpointRow, signal?: AbortSignal): Promise<boolean> {
    return saveRewindCheckpointRow(this.storage, this.logger, row, signal)
  }

  /** Wait for any overlapping active file restore, then capture a pre-turn baseline under a 5 s budget. */
  async captureTurnBaseline(input: CaptureTurnBaselineInput): Promise<void> {
    return captureTurnBaseline(
      {
        storage: this.storage,
        workspaceLocks: this.workspaceLocks,
        logger: this.logger,
        timeouts: this.timeouts,
        now: this.now,
        scheduleExcessPrune: (sessionId) => this.cleaner.scheduleExcessPrune(sessionId),
        waitForWorkspaceRestore: this.waitForWorkspaceRestore,
        saveRow: (row, signal) => this.saveRow(row, signal)
      },
      input
    )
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
      return {
        canRestoreFiles: false,
        reason: unavailableReasonForCheckpointStatus(row.status)
      }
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

  turnDiffBounds(input: {
    sessionId: string
    itemId: string
    filePath?: string
    /** True when `filePath` is named from the session's own directory. */
    fromSessionDirectory?: boolean
    signal?: AbortSignal
  }) {
    return readTurnDiffBounds(this.storage, input)
  }

  /** Preflight check before provider rollback: verifies checkpoint and idle workspace. */
  async preflightRestoreForRewind(input: {
    sessionId: string
    itemId: string
    isWorkspaceBusy: RewindCheckpointWorkspaceBusyCheck
  }): Promise<AgentSessionRewindReason | null> {
    const availability = await this.checkRewindCheckpoint(input)
    return availability.canRestoreFiles
      ? null
      : availability.reason === 'workspace-busy'
        ? 'workspace-busy'
        : 'checkpoint-unavailable'
  }

  hasActiveRestore = (excludingSessionId?: string) =>
    this.workspaceLocks.hasActiveRestore(excludingSessionId)

  waitForWorkspaceRestore: WorkspaceLockMap['waitForActiveRestore'] = async (...args) => {
    try {
      await this.workspaceLocks.waitForActiveRestore(...args)
    } catch (error) {
      if (isWorkspaceRestoreWaitTimeoutError(error)) {
        this.logger.warn('blocking send while file rewind restore fence wait timed out', {
          scope: 'rewind-checkpoint-restore-fence',
          cwd: args[0],
          sessionId: args[3],
          workspaceId: args[4],
          error
        })
      }
      throw error
    }
  }

  /** Restore disk to `itemId`'s checkpoint under the workspace lock, rolling back on error. */
  async restoreForRewind(input: {
    sessionId: string
    itemId: string
    operationId: string
    workspaceId?: string
    isWorkspaceBusy: RewindCheckpointWorkspaceBusyCheck
  }): Promise<RewindFileRestoreOutcome> {
    if (this.storage.isClosed) {
      return { ok: false, reason: 'checkpoint-unavailable' }
    }
    const row = await this.storage
      .read({
        kind: 'lookup',
        sessionId: input.sessionId,
        itemId: input.itemId
      })
      .catch(() => null)
    if (!row || row.status !== 'ready') {
      return { ok: false, reason: 'checkpoint-unavailable' }
    }
    return this.workspaceLocks.runRestore(
      row.cwd,
      row.wslDistro,
      () => executeRewindCheckpointRestore({ ...input, row, logger: this.logger }),
      {
        sessionId: input.sessionId,
        ...(input.workspaceId !== undefined ? { workspaceId: input.workspaceId } : {})
      }
    )
  }

  pruneAfterRewind = (sessionId: string, removedItemIds: readonly string[]) =>
    this.cleaner.pruneAfterRewind(sessionId, removedItemIds)

  deleteSessionCheckpoints = (sessionId: string) => this.cleaner.deleteSessionCheckpoints(sessionId)

  drainDeletingCheckpoints = () => this.cleaner.drainDeletingCheckpoints()
}
