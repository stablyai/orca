import { readFolderCheckpoint, type FolderCheckpointWorkspace } from './folder-rewind-checkpoint'
import { waitForPromiseWithSignal } from '../../../shared/concurrency/abort-signal-reason'
import type { StructuredAgentSessionLogger } from '../agent-session-wire/host/structured-agent-session-logger'
import type { CheckpointGitTarget } from './git-checkpoint-env'
import {
  isGitCheckpointRepository,
  resolveCheckpointGitCommonDir
} from './git-checkpoint-repo-probe'
import { captureGitCheckpoint } from './git-checkpoint-capture'
import { copyGitCheckpointRefIfUnchanged } from './git-checkpoint-restore'
import {
  BASELINE_CAPTURE_BUDGET_MS,
  type CheckpointTimeoutTracker
} from './rewind-checkpoint-budget'
import type { RewindCheckpointRow, RewindCheckpointStorage } from './rewind-checkpoint-storage'

export async function saveRewindCheckpointRow(
  storage: RewindCheckpointStorage,
  logger: StructuredAgentSessionLogger,
  row: RewindCheckpointRow,
  signal?: AbortSignal,
  folderBaseline?: string
): Promise<boolean> {
  if (storage.readOnly || storage.isClosed || signal?.aborted) {
    return false
  }
  try {
    const write = storage.write({ kind: 'upsert', row, folderBaseline })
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

/** Capture one pre-turn git checkpoint ref and persist its metadata under the caller's signal budget. */
export async function executeRewindCheckpointCapture(input: {
  storage: RewindCheckpointStorage
  logger: StructuredAgentSessionLogger
  timeouts: CheckpointTimeoutTracker
  sessionId: string
  cwd: string
  wslDistro: string | null
  checkpointRef: string
  folderWorkspace?: FolderCheckpointWorkspace
  lockKey: string
  baseRow: Omit<RewindCheckpointRow, 'status'>
  signal: AbortSignal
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
  if (!(await isGitCheckpointRepository(target))) {
    if (
      input.folderWorkspace &&
      !wslDistro &&
      (process.platform === 'darwin' || process.platform === 'linux')
    ) {
      const folderBaseline = await readFolderCheckpoint(
        input.folderWorkspace,
        cwd,
        null,
        input.signal
      )
      input.signal.throwIfAborted()
      await saveRewindCheckpointRow(
        storage,
        logger,
        { ...baseRow, checkpointRef: '', status: 'folder-ready' },
        input.signal,
        folderBaseline
      )
      timeouts.clear(lockKey)
      return
    }
    await saveRow({ ...baseRow, status: 'missing' }, input.signal)
    return
  }
  baseRow.gitCommonDir = await resolveCheckpointGitCommonDir(target).catch(() => null)
  // Persist capture ownership with gitCommonDir BEFORE publishing any Git ref, separate from deleting debt.
  if (!(await saveRow({ ...baseRow, status: 'capturing' }, input.signal))) {
    return
  }
  const latest = await storage
    .read({ kind: 'latest-ready', sessionId, cwd, wslDistro }, input.signal)
    .catch(() => null)
  if (
    latest &&
    latest.checkpointRef !== checkpointRef &&
    (await copyGitCheckpointRefIfUnchanged(target, latest.checkpointRef, checkpointRef).catch(
      () => false
    ))
  ) {
    timeouts.clear(lockKey)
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
  const captured = await captureGitCheckpoint(target, checkpointRef)
  timeouts.clear(lockKey)
  await saveRow(
    {
      ...baseRow,
      gitCommonDir: captured.gitCommonDir ?? baseRow.gitCommonDir,
      status: 'ready'
    },
    input.signal
  )
}
