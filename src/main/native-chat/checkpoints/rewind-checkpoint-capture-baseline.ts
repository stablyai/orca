import type { StructuredAgentSessionLogger } from '../agent-session-wire/host/structured-agent-session-logger'
import {
  BASELINE_CAPTURE_BUDGET_MS,
  combineCheckpointSignals,
  isCheckpointTimeoutError,
  isWorkspaceRestoreWaitTimeoutError,
  turnCheckpointRef,
  workspaceLockKey,
  type CheckpointTimeoutTracker,
  type WorkspaceLockMap,
  type WorkspaceScope
} from './rewind-checkpoint-budget'
import { runRewindCheckpointCaptureAttempt } from './rewind-checkpoint-capture-transaction'
import type { RewindCheckpointRow, RewindCheckpointStorage } from './rewind-checkpoint-storage'

/** The prompt that opens one turn, whose baseline the capture fills. */
export type CaptureTurnBaselineInput = {
  sessionId: string
  itemId: string
  cwd: string
  wslDistro: string | null
  workspaceId?: string
  signal?: AbortSignal
}

/** What capturing one pre-turn baseline needs from the service's own parts. */
export type RewindCheckpointBaselineCapture = {
  storage: RewindCheckpointStorage
  workspaceLocks: WorkspaceLockMap
  logger: StructuredAgentSessionLogger
  timeouts: CheckpointTimeoutTracker
  now: () => number
  /** Prunes sessions over the ready/total caps after a row lands. */
  scheduleExcessPrune: (sessionId: string) => void
  waitForWorkspaceRestore: WorkspaceLockMap['waitForActiveRestore']
  saveRow: (row: RewindCheckpointRow, signal?: AbortSignal) => Promise<boolean>
}

/** Wait for any overlapping active file restore, then capture a pre-turn baseline under a 5 s budget. */
export async function captureTurnBaseline(
  deps: RewindCheckpointBaselineCapture,
  input: CaptureTurnBaselineInput
): Promise<void> {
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
  await deps.waitForWorkspaceRestore(cwd, wslDistro, signal, sessionId, workspaceId, {
    onScope: (scope) => recordResolvedScope(scope, true)
  })
  if (deps.storage.readOnly || deps.storage.isClosed || signal?.aborted) {
    return
  }
  const budget = combineCheckpointSignals(signal, BASELINE_CAPTURE_BUDGET_MS)
  const checkpointRef = turnCheckpointRef(sessionId, itemId)
  const lockKey = workspaceLockKey(cwd, wslDistro)
  const now = deps.now()
  let fenceTimedOut = false
  const baseRow: Omit<RewindCheckpointRow, 'status'> = {
    sessionId,
    itemId,
    checkpointRef,
    cwd,
    wslDistro,
    gitCommonDir: null,
    capturedAt: now
  }
  try {
    await runRewindCheckpointCaptureAttempt({
      storage: deps.storage,
      workspaceLocks: deps.workspaceLocks,
      logger: deps.logger,
      timeouts: deps.timeouts,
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
      onScheduleExcessPrune: () => deps.scheduleExcessPrune(sessionId)
    })
  } catch (error) {
    if (signal?.aborted) {
      return
    }
    let blockedByRestore = false
    if (budget.timedOut()) {
      try {
        blockedByRestore = await deps.workspaceLocks.hasOverlappingActiveRestore(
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
          deps.logger.warn('blocking send while file rewind restore fence wait timed out', {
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
        deps.timeouts.noteTimeout(lockKey, deps.now())
      } else {
        deps.timeouts.clear(lockKey)
      }
    }
    deps.logger.warn('capturing pre-turn rewind checkpoint failed', {
      scope: 'rewind-checkpoint-capture',
      sessionId,
      itemId,
      timedOut: budget.timedOut(),
      error
    })
    // Never block prompt delivery past the capture budget waiting on bulk SQLite writes.
    void deps
      .saveRow({ ...baseRow, status: 'error' })
      .finally(() => deps.scheduleExcessPrune(sessionId))
  } finally {
    budget.cleanup()
    // Re-fence on every non-aborted exit (cap, backoff, timeout, or capture) against restores started mid-flight.
    if (!signal?.aborted && !fenceTimedOut) {
      await deps.waitForWorkspaceRestore(cwd, wslDistro, signal, sessionId, workspaceId, {
        scope: resolvedScope,
        scopeHasWslRealPath: resolvedScopeHasWslRealPath
      })
    }
  }
}
