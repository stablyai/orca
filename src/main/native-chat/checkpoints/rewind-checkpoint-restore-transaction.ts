import { setTimeout as delay } from 'node:timers/promises'
import type { AgentSessionRewindPartlyRestored } from '#shared/agent-session/lifecycle/rewind/agent-session-rewind'
import type { AgentSessionRewindReason } from '#shared/agent-session/lifecycle/rewind/agent-session-rewind-reasons'
import { runWithGitCause } from '../../observability/git-operation-cause'
import type { StructuredAgentSessionLogger } from '../agent-session-wire/host/structured-agent-session-logger'
import { isGitIndexLockedError, type CheckpointGitTarget } from './git/git-checkpoint-env'
import { lostNotebookOutputs } from './git/git-checkpoint-notebook-outputs'
import { RawWorkspaceBackup } from './git/git-checkpoint-raw-backup'
import { hasGitCheckpointRef, restoreGitCheckpoint } from './git/git-checkpoint-restore'
import {
  RESTORE_MUTATION_TIMEOUT_MS,
  type RewindCheckpointWorkspaceBusyCheck,
  type RewindFileRestoreOutcome
} from './rewind-checkpoint-budget'
import {
  readRewindCheckpointFolderTarget,
  rewindCheckpointFolderRefusal,
  rewindCheckpointPathOffLetter
} from './rewind-checkpoint-folder-target'
import type { RewindCheckpointRow } from './rewind-checkpoint-storage'
import {
  resolveRewindWorkspace,
  resolveSameDeviceBackupRoot
} from './rewind-checkpoint-workspace-device'

// Giving up midway leaves the files half restored, so a missing answer is asked for again first.
const FOLDER_ANSWER_WAIT_MS = 10_000
const FOLDER_ANSWER_RETRY_MS = 250

async function readSettledFolder(row: RewindCheckpointRow) {
  const deadline = performance.now() + FOLDER_ANSWER_WAIT_MS
  for (;;) {
    const target = await readRewindCheckpointFolderTarget(row.cwd)
    const refusal = rewindCheckpointFolderRefusal(row.cwd, row.folderTarget, target)
    if (refusal !== 'folder-unverified' || performance.now() >= deadline) {
      return { target, refusal }
    }
    await delay(FOLDER_ANSWER_RETRY_MS)
  }
}

/** Restore `row` using a scratch index and a raw byte-for-byte rollback backup (never touching `.git/index`). */
export function executeRewindCheckpointRestore(input: {
  sessionId: string
  itemId: string
  operationId: string
  row: RewindCheckpointRow
  isWorkspaceBusy: RewindCheckpointWorkspaceBusyCheck
  logger: StructuredAgentSessionLogger
}): Promise<RewindFileRestoreOutcome> {
  return runWithGitCause(
    { family: 'checkpoint', reason: 'checkpoint-restore', cache: 'uncached' },
    undefined,
    () => runRewindCheckpointRestore(input)
  )
}

async function runRewindCheckpointRestore(input: {
  sessionId: string
  itemId: string
  operationId: string
  row: RewindCheckpointRow
  isWorkspaceBusy: RewindCheckpointWorkspaceBusyCheck
  logger: StructuredAgentSessionLogger
}): Promise<RewindFileRestoreOutcome> {
  const { row, logger } = input
  const { target: folderTarget, refusal } = await readSettledFolder(row)
  if (refusal) {
    return { ok: false, reason: refusal }
  }
  const assertFolderHolds = async (): Promise<void> => {
    if ((await readSettledFolder(row)).refusal) {
      throw new Error('The drive letter may lead to another folder now.')
    }
  }
  if (await input.isWorkspaceBusy(row.cwd, row.wslDistro, input.sessionId)) {
    return { ok: false, reason: 'workspace-busy' }
  }
  const target: CheckpointGitTarget = {
    cwd: row.cwd,
    wslDistro: row.wslDistro,
    timeoutMs: RESTORE_MUTATION_TIMEOUT_MS
  }
  if (!(await hasGitCheckpointRef(target, row.checkpointRef).catch(() => false))) {
    return { ok: false, reason: 'checkpoint-unavailable' }
  }
  const workspace = await resolveRewindWorkspace(row, target)
  if ('refusal' in workspace) {
    return { ok: false, reason: workspace.refusal }
  }
  target.cwd = workspace.cwd
  const backupRoot = await resolveSameDeviceBackupRoot({ ...row, cwd: target.cwd })
  let backup: RawWorkspaceBackup | null = null
  const keepBackup = async (kept: RawWorkspaceBackup) => {
    const showPath = (hostPath: string) =>
      rewindCheckpointPathOffLetter(hostPath, row.cwd, folderTarget)
    await kept.writeFileList(showPath).catch((listError: unknown) =>
      logger.warn('could not list the files in the kept backup', {
        scope: 'rewind-checkpoint-rollback',
        sessionId: input.sessionId,
        error: listError
      })
    )
    return { folder: showPath(row.cwd), backupDir: showPath(kept.backupDir) }
  }
  let keptFilesOfUnknownAge = false
  try {
    backup = await RawWorkspaceBackup.create(backupRoot, input.operationId)
    const restored = await restoreGitCheckpoint(target, row.checkpointRef, {
      backup,
      assertFolderHolds,
      capturedAtMs: row.workspaceClockMs ?? null,
      onKeptFilesOfUnknownAge: () => (keptFilesOfUnknownAge = true)
    })
    if (!restored) {
      throw new Error('checkpoint ref became unavailable during restore')
    }
    // The backup is the only copy of anything the last writes replaced in another folder.
    await assertFolderHolds()
    const outputsLost = await lostNotebookOutputs(target, backup.replacedFiles()).catch(
      (error: unknown) => {
        logger.warn('could not check notebooks for lost outputs; raw backup kept', {
          scope: 'rewind-checkpoint-restore',
          sessionId: input.sessionId,
          error
        })
        return true
      }
    )
    if (outputsLost) {
      return {
        ok: false,
        reason: 'file-restore-failed',
        partlyRestored: await keepBackup(backup)
      }
    }
    await backup.cleanup()
    return { ok: true, ...(keptFilesOfUnknownAge ? { keptFilesOfUnknownAge } : {}) }
  } catch (error) {
    const reason: AgentSessionRewindReason = isGitIndexLockedError(error)
      ? 'git-index-locked'
      : 'file-restore-failed'
    logger.warn('restoring rewind checkpoint failed', {
      scope: 'rewind-checkpoint-restore',
      sessionId: input.sessionId,
      itemId: input.itemId,
      error
    })
    let partlyRestored: AgentSessionRewindPartlyRestored | undefined
    if (backup) {
      const outcome = await backup.rollback(assertFolderHolds)
      if (outcome.failed === 0) {
        await backup.cleanup()
      } else {
        partlyRestored = await keepBackup(backup)
        // Keep the raw backup directory on disk as the only copy of the user's pre-rewind files.
        logger.warn('failed to roll back workspace after rewind failure; raw backup kept', {
          scope: 'rewind-checkpoint-rollback',
          sessionId: input.sessionId,
          cwd: target.cwd,
          backupDir: partlyRestored.backupDir,
          failedEntries: outcome.failed,
          error: outcome.errors[0]
        })
      }
    }
    return { ok: false, reason, ...(partlyRestored ? { partlyRestored } : {}) }
  }
}
