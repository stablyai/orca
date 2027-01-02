import type {
  AgentSessionChangesSinceResult,
  AgentSessionRewindCheckpointAvailability
} from '#shared/agent-session/lifecycle/rewind/agent-session-rewind'
import type { AgentSessionRewindReason } from '#shared/agent-session/lifecycle/rewind/agent-session-rewind-reasons'
import type { StructuredAgentSessionLogger } from '../agent-session-wire/host/structured-agent-session-logger'
import { captureGitCheckpoint } from './git/git-checkpoint-capture'
import {
  buildCheckpointEnv,
  CHECKPOINT_IDENTITY_ENV,
  runCheckpointGit
} from './git/git-checkpoint-env'
import { hasGitCheckpointRef } from './git/git-checkpoint-restore'
import {
  BASELINE_CAPTURE_BUDGET_MS,
  checkpointScopeRefPrefix,
  CheckpointTimeoutTracker,
  CLEANUP_TIMEOUT_MS,
  combineCheckpointSignals,
  isCheckpointTimeoutError,
  isWorkspaceRestoreWaitTimeoutError,
  turnCheckpointRef,
  unavailableReasonForCheckpointStatus,
  workspaceLockKey,
  WorkspaceLockMap,
  type RewindCheckpointWorkspaceBusyCheck,
  type RewindFileRestoreOutcome,
  type WorkspaceScope
} from './rewind-checkpoint-budget'
import {
  runRewindCheckpointCaptureAttempt,
  saveRewindCheckpointRow
} from './rewind-checkpoint-capture-transaction'
import { RewindCheckpointCleaner } from './rewind-checkpoint-cleaner'
import { withCheckpointGitCause } from './rewind-checkpoint-git-cause'
import { RewindCheckpointIndexWarmer } from './rewind-checkpoint-index-warmup'
import { executeRewindCheckpointRestore } from './rewind-checkpoint-restore-transaction'
import { resolveRewindWorkspace } from './rewind-checkpoint-workspace-device'
import {
  readRewindCheckpointFolderTarget,
  rewindCheckpointFolderRefusal
} from './rewind-checkpoint-folder-target'
import type { RewindCheckpointRow, RewindCheckpointStorage } from './rewind-checkpoint-storage'

export { checkpointScopeRefPrefix, turnCheckpointRef, type RewindFileRestoreOutcome }

export class RewindCheckpointService {
  private readonly workspaceLocks = new WorkspaceLockMap()
  private readonly timeouts = new CheckpointTimeoutTracker()
  private readonly cleaner: RewindCheckpointCleaner
  private readonly indexWarmer: RewindCheckpointIndexWarmer

  constructor(
    private readonly storage: RewindCheckpointStorage,
    private readonly logger: StructuredAgentSessionLogger,
    private readonly now: () => number = () => Date.now(),
    private readonly startCaptureBudget = (signal?: AbortSignal) =>
      combineCheckpointSignals(signal, BASELINE_CAPTURE_BUDGET_MS)
  ) {
    this.cleaner = new RewindCheckpointCleaner(storage, this.workspaceLocks, logger, now)
    this.indexWarmer = new RewindCheckpointIndexWarmer(this.timeouts, logger)
  }

  private saveRow(row: RewindCheckpointRow, signal?: AbortSignal): Promise<boolean> {
    return saveRewindCheckpointRow(this.storage, this.logger, row, signal)
  }

  /** Wait for any overlapping active file restore, then capture a pre-turn baseline under a 5 s budget. */
  async captureTurnBaseline(input: {
    sessionId: string
    itemId: string
    cwd: string
    wslDistro: string | null
    workspaceId?: string
    signal?: AbortSignal
  }): Promise<void> {
    const { sessionId, itemId, cwd, wslDistro, workspaceId, signal } = input
    if (signal?.aborted) {
      return
    }
    let resolvedScope: WorkspaceScope | null = null
    let resolvedScopeHasWslRealPath = false
    const recordResolvedScope = (scope: WorkspaceScope, hasWslRealPath: boolean): void => {
      if (!resolvedScope || (hasWslRealPath && !resolvedScopeHasWslRealPath)) {
        resolvedScope = scope
        resolvedScopeHasWslRealPath = hasWslRealPath
      }
    }
    await this.waitForWorkspaceRestore(cwd, wslDistro, signal, sessionId, workspaceId, {
      onScope: (scope) => recordResolvedScope(scope, true)
    })
    if (this.storage.readOnly || this.storage.isClosed || signal?.aborted) {
      return
    }
    const budget = this.startCaptureBudget(signal)
    const checkpointRef = turnCheckpointRef(sessionId, itemId)
    const lockKey = workspaceLockKey(cwd, wslDistro)
    const now = this.now()
    let fenceTimedOut = false
    const baseRow: Omit<RewindCheckpointRow, 'status'> = {
      sessionId,
      itemId,
      checkpointRef,
      cwd,
      wslDistro,
      gitCommonDir: null,
      folderTarget: null,
      capturedAt: now
    }
    try {
      await runRewindCheckpointCaptureAttempt({
        storage: this.storage,
        workspaceLocks: this.workspaceLocks,
        logger: this.logger,
        timeouts: this.timeouts,
        indexWarmer: this.indexWarmer,
        sessionId,
        cwd,
        wslDistro,
        checkpointRef,
        lockKey,
        now,
        baseRow,
        signal: budget.signal,
        scope: resolvedScope,
        onScope: (scope) => recordResolvedScope(scope, false),
        onScheduleExcessPrune: () => this.cleaner.scheduleExcessPrune(sessionId)
      })
    } catch (error) {
      if (signal?.aborted) {
        return
      }
      let blockedByRestore = false
      if (budget.timedOut()) {
        try {
          blockedByRestore = await this.workspaceLocks.hasOverlappingActiveRestore(
            cwd,
            wslDistro,
            sessionId,
            {
              signal,
              workspaceId,
              scope: resolvedScope,
              scopeHasWslRealPath: resolvedScopeHasWslRealPath,
              onScope: (scope) => recordResolvedScope(scope, true)
            }
          )
        } catch (fenceError) {
          if (isWorkspaceRestoreWaitTimeoutError(fenceError)) {
            fenceTimedOut = true
            this.logger.warn('blocking send while file rewind restore fence wait timed out', {
              scope: 'rewind-checkpoint-restore-fence',
              sessionId,
              itemId,
              cwd,
              error: fenceError
            })
          }
          throw fenceError
        }
        if (signal?.aborted) {
          return
        }
      }
      if (!blockedByRestore) {
        if (budget.timedOut() || isCheckpointTimeoutError(error)) {
          this.timeouts.noteTimeout(lockKey, this.now())
        } else {
          this.timeouts.clear(lockKey)
        }
      }
      this.logger.warn('capturing pre-turn rewind checkpoint failed', {
        scope: 'rewind-checkpoint-capture',
        sessionId,
        itemId,
        timedOut: budget.timedOut(),
        error
      })
      // Never block prompt delivery past the capture budget waiting on bulk SQLite writes.
      void this.saveRow({ ...baseRow, status: 'error' }).finally(() =>
        this.cleaner.scheduleExcessPrune(sessionId)
      )
    } finally {
      budget.cleanup()
      // Re-fence on every non-aborted exit (cap, backoff, timeout, or capture) against restores started mid-flight.
      if (!signal?.aborted && !fenceTimedOut) {
        await this.waitForWorkspaceRestore(cwd, wslDistro, signal, sessionId, workspaceId, {
          scope: resolvedScope,
          scopeHasWslRealPath: resolvedScopeHasWslRealPath
        })
      }
    }
  }

  /** Read-only check called when the rewind dialog opens; honors `signal` to stop abandoned work. */
  async checkRewindCheckpoint(input: {
    sessionId: string
    itemId: string
    isWorkspaceBusy: RewindCheckpointWorkspaceBusyCheck
    checkpointFolderHolds?: (sessionId: string, cwd: string) => boolean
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
    // First: a moved chat's checkpoint on a letter is refused for good, wherever the letter leads.
    if (input.checkpointFolderHolds?.(input.sessionId, row.cwd) === false) {
      return { canRestoreFiles: false, reason: 'checkpoint-unavailable' }
    }
    const target = await readRewindCheckpointFolderTarget(row.cwd)
    const refusal = rewindCheckpointFolderRefusal(row.cwd, row.folderTarget, target)
    if (refusal) {
      return { canRestoreFiles: false, reason: refusal }
    }
    if (await input.isWorkspaceBusy(row.cwd, row.wslDistro, input.sessionId, input.signal)) {
      return { canRestoreFiles: false, reason: 'workspace-busy' }
    }
    if (input.signal?.aborted) {
      return { canRestoreFiles: false, reason: 'checkpoint-unavailable' }
    }
    const gitTarget = {
      cwd: row.cwd,
      wslDistro: row.wslDistro,
      ...(input.signal ? { signal: input.signal } : {}),
      timeoutMs: CLEANUP_TIMEOUT_MS
    }
    const workspace = await withCheckpointGitCause('checkpoint-restore', async () => {
      if (!(await hasGitCheckpointRef(gitTarget, row.checkpointRef).catch(() => false))) {
        return null
      }
      return resolveRewindWorkspace(row, gitTarget)
    })
    if (!workspace) {
      return { canRestoreFiles: false, reason: 'checkpoint-unavailable' }
    }
    if (!('refusal' in workspace)) {
      return { canRestoreFiles: true }
    }
    const moved = workspace.refusal === 'folder-changed'
    return { canRestoreFiles: false, reason: moved ? 'folder-changed' : 'checkpoint-unavailable' }
  }

  /** The files as they are now, as a commit on top of `itemId`'s checkpoint. No file, index or turn ref changes. */
  async changesSince(input: {
    sessionId: string
    itemId: string
    checkpointFolderHolds: (sessionId: string, cwd: string) => boolean
  }): Promise<AgentSessionChangesSinceResult> {
    const { sessionId, itemId } = input
    const row = await this.storage.read({ kind: 'lookup', sessionId, itemId })
    if (!row) {
      return { reason: 'no-checkpoint' }
    }
    // The next message waits for this lock, so take no longer than its own snapshot may.
    const timeoutMs = BASELINE_CAPTURE_BUDGET_MS
    const signal = AbortSignal.timeout(timeoutMs)
    const target = { cwd: row.cwd, wslDistro: row.wslDistro, signal, timeoutMs }
    const commitNow = async (): Promise<AgentSessionChangesSinceResult> => {
      const check = await this.checkRewindCheckpoint({
        ...input,
        signal,
        isWorkspaceBusy: async () => false
      })
      if (!check.canRestoreFiles) {
        return { reason: check.reason }
      }
      const workspace = await resolveRewindWorkspace(row, target)
      if ('refusal' in workspace) {
        return { reason: 'folder-changed' }
      }
      const git = { ...target, cwd: workspace.cwd }
      const ref = `${checkpointScopeRefPrefix(sessionId)}changes-since`
      const tree = `${(await captureGitCheckpoint(git, ref)).commitOid}^{tree}`
      const args = ['commit-tree', tree, '-p', row.checkpointRef, '-m', 'Changes']
      const env = buildCheckpointEnv(CHECKPOINT_IDENTITY_ENV)
      const commitOid = (await runCheckpointGit(git, args, { env })).stdout.trim()
      // Keeps Git from cleaning up the shown commit; deleting the chat deletes the ref.
      await runCheckpointGit(git, ['update-ref', ref, commitOid])
      return { commitOid }
    }
    return this.workspaceLocks.run(row.cwd, row.wslDistro, commitNow, signal)
  }

  /** Preflight check before provider rollback: verifies checkpoint and idle workspace. */
  async preflightRestoreForRewind(input: {
    sessionId: string
    itemId: string
    isWorkspaceBusy: RewindCheckpointWorkspaceBusyCheck
    checkpointFolderHolds?: (sessionId: string, cwd: string) => boolean
  }): Promise<AgentSessionRewindReason | null> {
    const availability = await this.checkRewindCheckpoint(input)
    return availability.canRestoreFiles
      ? null
      : availability.reason === 'workspace-busy' ||
          availability.reason === 'folder-changed' ||
          availability.reason === 'folder-unverified'
        ? availability.reason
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
    checkpointFolderHolds?: (sessionId: string, cwd: string) => boolean
  }): Promise<RewindFileRestoreOutcome> {
    if (this.storage.isClosed) {
      return { ok: false, reason: 'checkpoint-unavailable' }
    }
    const row = await this.storage
      .read({ kind: 'lookup', sessionId: input.sessionId, itemId: input.itemId })
      .catch(() => null)
    if (
      !row ||
      row.status !== 'ready' ||
      input.checkpointFolderHolds?.(input.sessionId, row.cwd) === false
    ) {
      return { ok: false, reason: 'checkpoint-unavailable' }
    }
    return this.workspaceLocks.runRestore(
      row.cwd,
      row.wslDistro,
      () =>
        withCheckpointGitCause('checkpoint-restore', async () => {
          // Windows cannot shorten a file Git is hashing; no capture can start another pass under this lock.
          await this.indexWarmer.stopInWorkspace(row.cwd, row.wslDistro)
          return executeRewindCheckpointRestore({ ...input, row, logger: this.logger })
        }),
      {
        sessionId: input.sessionId,
        ...(input.workspaceId !== undefined ? { workspaceId: input.workspaceId } : {})
      }
    )
  }

  pruneAfterRewind = (sessionId: string, removedItemIds: readonly string[]) =>
    this.cleaner.pruneAfterRewind(sessionId, removedItemIds)

  // Under the workspace lock no capture of this chat is left that could start another pass.
  deleteSessionCheckpoints = (sessionId: string) =>
    this.cleaner.deleteSessionCheckpoints(sessionId, () =>
      this.indexWarmer.stopSessions([sessionId])
    )

  stopIndexPasses = (sessionIds: readonly string[]) => this.indexWarmer.stopSessions(sessionIds)

  dispose = () => this.indexWarmer.dispose()

  drainDeletingCheckpoints = () => this.cleaner.drainDeletingCheckpoints()
}
