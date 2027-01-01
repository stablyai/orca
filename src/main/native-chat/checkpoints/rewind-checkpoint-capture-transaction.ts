import { waitForPromiseWithSignal } from '#shared/concurrency/abort-signal-reason'
import { GitCommandTimeoutError } from '#shared/git/commands/git-command-timeout'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import { isNotGitRepositoryError } from '../../git/worktrees/worktree-operation-options'
import type { StructuredAgentSessionLogger } from '../agent-session-wire/host/structured-agent-session-logger'
import { isLocalDirectoryAbsent, isOutsideLocalGitRepository } from './git/git-checkpoint-cleanup'
import { checkpointWslDistro, type CheckpointGitTarget } from './git/git-checkpoint-env'
import { probeCheckpoint, type CaptureLook } from './git/git-checkpoint-capture-look'
import { isGitCheckpointRepository } from './git/git-checkpoint-repo-probe'
import { captureGitCheckpoint, type CaptureGitCheckpointResult } from './git/git-checkpoint-capture'
import { copyGitCheckpointRefIfUnchanged } from './git/git-checkpoint-restore'
import {
  ADMISSION_CAP_ROWS_PER_SESSION,
  BASELINE_CAPTURE_BUDGET_MS,
  type CheckpointTimeoutTracker,
  type WorkspaceLockMap,
  type WorkspaceScope
} from './rewind-checkpoint-budget'
import { readRewindCheckpointFolderTarget } from './rewind-checkpoint-folder-target'
import { withCheckpointGitCause } from './rewind-checkpoint-git-cause'
import type { RewindCheckpointIndexWarmer } from './rewind-checkpoint-index-warmup'
import type { RewindCheckpointRow, RewindCheckpointStorage } from './rewind-checkpoint-storage'
import {
  readWorkspaceClockMs,
  resolveOpenableWorkspace
} from './rewind-checkpoint-workspace-device'

export async function saveRewindCheckpointRow(
  storage: RewindCheckpointStorage,
  logger: StructuredAgentSessionLogger,
  row: RewindCheckpointRow,
  signal?: AbortSignal
): Promise<boolean> {
  if (storage.readOnly || storage.isClosed || signal?.aborted) {
    return false
  }
  try {
    const write = storage.write({ kind: 'upsert', row })
    await (signal ? waitForPromiseWithSignal(write, signal) : write)
    return true
  } catch (error) {
    if (signal?.aborted) {
      return false
    }
    logger.warn('saving rewind checkpoint metadata failed', {
      scope: 'rewind-checkpoint-save',
      sessionId: row.sessionId,
      itemId: row.itemId,
      error
    })
    return false
  }
}

/** Check admission cap, non-git fast path, timeout backoff, and run locked capture under `signal`. */
export async function runRewindCheckpointCaptureAttempt(input: {
  storage: RewindCheckpointStorage
  workspaceLocks: WorkspaceLockMap
  logger: StructuredAgentSessionLogger
  timeouts: CheckpointTimeoutTracker
  indexWarmer: RewindCheckpointIndexWarmer
  sessionId: string
  cwd: string
  wslDistro: string | null
  checkpointRef: string
  lockKey: string
  now: number
  baseRow: Omit<RewindCheckpointRow, 'status'>
  signal: AbortSignal
  scope: WorkspaceScope | null
  onScope: (scope: WorkspaceScope) => void
  onScheduleExcessPrune: () => void
}): Promise<void> {
  const {
    storage,
    workspaceLocks,
    logger,
    timeouts,
    indexWarmer,
    sessionId,
    cwd,
    wslDistro,
    checkpointRef,
    lockKey,
    now,
    baseRow,
    signal,
    scope,
    onScope,
    onScheduleExcessPrune
  } = input
  const existingCount = await storage
    .read({ kind: 'count-session', sessionId }, signal)
    .catch(() => 0)
  if (signal.aborted) {
    return
  }
  if (existingCount >= ADMISSION_CAP_ROWS_PER_SESSION) {
    onScheduleExcessPrune()
    return
  }
  const outsideRepo = await waitForPromiseWithSignal(
    isOutsideLocalGitRepository({ cwd, wslDistro }),
    signal
  )
  if (outsideRepo) {
    timeouts.clear(lockKey)
    await saveRewindCheckpointRow(storage, logger, { ...baseRow, status: 'missing' }, signal)
    if (!signal.aborted) {
      onScheduleExcessPrune()
    }
    return
  }
  if (timeouts.shouldSkip(lockKey, now)) {
    logger.warn('skipping rewind baseline after repeated capture timeouts', {
      scope: 'rewind-checkpoint-capture',
      sessionId,
      cwd
    })
    void saveRewindCheckpointRow(storage, logger, { ...baseRow, status: 'error' }).finally(
      onScheduleExcessPrune
    )
    return
  }
  let warmUpAfterTimeout = false
  await workspaceLocks.run(
    cwd,
    wslDistro,
    () =>
      withCheckpointGitCause('checkpoint-capture', () =>
        executeRewindCheckpointCapture({
          storage,
          logger,
          timeouts,
          indexWarmer,
          sessionId,
          cwd,
          wslDistro,
          checkpointRef,
          lockKey,
          baseRow,
          signal,
          onCaptureTimeout: () => {
            warmUpAfterTimeout = true
          }
        })
      ).catch((error: unknown) => {
        // Start inside the lock task, after the capture cause scope closes,
        // so warmup neither races a queued restore nor inherits its label.
        if (warmUpAfterTimeout) {
          void indexWarmer.start({ sessionId, cwd, wslDistro, checkpointRef, lockKey })
        }
        throw error
      }),
    signal,
    { scope, onScope }
  )
  onScheduleExcessPrune()
}

/** Capture one pre-turn git checkpoint ref and persist its metadata under the caller's signal budget. */
async function executeRewindCheckpointCapture(input: {
  storage: RewindCheckpointStorage
  logger: StructuredAgentSessionLogger
  timeouts: CheckpointTimeoutTracker
  indexWarmer: RewindCheckpointIndexWarmer
  sessionId: string
  cwd: string
  wslDistro: string | null
  checkpointRef: string
  lockKey: string
  baseRow: Omit<RewindCheckpointRow, 'status'>
  signal: AbortSignal
  onCaptureTimeout: () => void
}): Promise<void> {
  const { storage, logger, timeouts, sessionId, cwd, wslDistro, checkpointRef, lockKey, baseRow } =
    input
  const saveRow = (row: RewindCheckpointRow, rowSignal?: AbortSignal) =>
    saveRewindCheckpointRow(storage, logger, row, rowSignal)
  if (input.signal.aborted) {
    throw input.signal.reason
  }
  const target: CheckpointGitTarget = {
    cwd,
    wslDistro,
    signal: input.signal,
    timeoutMs: BASELINE_CAPTURE_BUDGET_MS
  }
  const latest = await storage
    .read({ kind: 'latest-ready', sessionId, cwd, wslDistro }, input.signal)
    .catch(() => null)
  const probe = latest ? probeCheckpoint(target, latest.checkpointRef) : null
  let isRepo: boolean
  try {
    // Git names a top level only inside a working tree.
    isRepo =
      (await probe?.repository.catch(() => null))?.exitCode === 0 ||
      (await isGitCheckpointRepository(target))
  } catch (error) {
    if (
      isNotGitRepositoryError(error) ||
      (!checkpointWslDistro(cwd, wslDistro) &&
        isDefinitiveAbsence(error) &&
        (await isLocalDirectoryAbsent(cwd).catch(() => false)))
    ) {
      isRepo = false
    } else {
      throw error
    }
  }
  if (!isRepo) {
    timeouts.clear(lockKey)
    await saveRow({ ...baseRow, status: 'missing' }, input.signal)
    return
  }
  baseRow.folderTarget = (await readRewindCheckpointFolderTarget(cwd)) ?? null
  const workspace = await resolveOpenableWorkspace(target).catch(() => null)
  baseRow.linkedFolder = workspace?.linkedFolder ?? null
  baseRow.gitCommonDir = workspace?.gitCommonDir ?? null
  baseRow.workspaceClockMs = workspace
    ? await readWorkspaceClockMs({ ...baseRow, cwd: workspace.cwd })
    : null
  // Persist capture ownership with gitCommonDir BEFORE publishing any Git ref, separate from deleting debt.
  if (!(await saveRow({ ...baseRow, status: 'capturing' }, input.signal))) {
    return
  }
  const look: CaptureLook = {}
  if (
    latest &&
    latest.checkpointRef !== checkpointRef &&
    latest.folderTarget === baseRow.folderTarget &&
    latest.linkedFolder === baseRow.linkedFolder &&
    (await copyGitCheckpointRefIfUnchanged(
      target,
      latest.checkpointRef,
      checkpointRef,
      true,
      look,
      probe
    ).catch(() => false))
  ) {
    timeouts.clear(lockKey)
    input.indexWarmer.noteCaptured(sessionId, lockKey)
    await saveRow(
      {
        ...baseRow,
        gitCommonDir: latest.gitCommonDir ?? baseRow.gitCommonDir,
        status: 'ready'
      },
      input.signal
    )
    return
  }
  let captured: CaptureGitCheckpointResult
  try {
    captured = await captureGitCheckpoint(
      { ...target, cwd: workspace?.cwd ?? cwd },
      checkpointRef,
      { look }
    )
  } catch (error) {
    if (
      error instanceof GitCommandTimeoutError ||
      input.signal.reason instanceof GitCommandTimeoutError
    ) {
      input.onCaptureTimeout()
    }
    throw error
  }
  timeouts.clear(lockKey)
  input.indexWarmer.noteCaptured(sessionId, lockKey)
  await saveRow(
    {
      ...baseRow,
      gitCommonDir: captured.gitCommonDir ?? baseRow.gitCommonDir,
      status: 'ready'
    },
    input.signal
  )
}
