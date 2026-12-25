import { stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import type { AgentSessionRewindPartlyRestored } from '../../../shared/agent-session/lifecycle/rewind/agent-session-rewind'
import type { AgentSessionRewindReason } from '../../../shared/agent-session/lifecycle/rewind/agent-session-rewind-reasons'
import { toWindowsWslUncPath } from '../../../shared/file-access/wsl-paths'
import type { StructuredAgentSessionLogger } from '../agent-session-wire/host/structured-agent-session-logger'
import {
  checkpointWslDistro,
  isGitIndexLockedError,
  type CheckpointGitTarget
} from './git-checkpoint-env'
import { resolveLocalGitCommonDir } from './git-checkpoint-repo-probe'
import { RawWorkspaceBackup } from './git-checkpoint-raw-backup'
import { hasGitCheckpointRef, restoreGitCheckpoint } from './git-checkpoint-restore'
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

async function resolveSameDeviceBackupRoot(row: RewindCheckpointRow): Promise<string> {
  const wslDistro = checkpointWslDistro(row.cwd, row.wslDistro)
  const toHostWsl = (p: string): string =>
    wslDistro && process.platform === 'win32' && p.startsWith('/')
      ? toWindowsWslUncPath(p, wslDistro)
      : p
  const hostCwd = toHostWsl(row.cwd)
  const localCommon = wslDistro ? null : await resolveLocalGitCommonDir(row.cwd)
  const rawCandidates = wslDistro
    ? [row.gitCommonDir ? toHostWsl(row.gitCommonDir) : null, toHostWsl('/tmp'), tmpdir()]
    : [localCommon, row.gitCommonDir, tmpdir()]
  const candidates = rawCandidates.filter(
    (candidate): candidate is string => typeof candidate === 'string' && candidate.length > 0
  )
  try {
    const cwdDev = (await stat(hostCwd, { bigint: true })).dev
    for (const candidate of candidates) {
      try {
        if ((await stat(candidate, { bigint: true })).dev === cwdDev) {
          return candidate
        }
      } catch {
        // Try next candidate.
      }
    }
  } catch {
    // Fall through to first candidate.
  }
  return candidates[0] ?? tmpdir()
}

/** Restore `row` using a scratch index and a raw byte-for-byte rollback backup (never touching `.git/index`). */
export async function executeRewindCheckpointRestore(input: {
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
  const backupRoot = await resolveSameDeviceBackupRoot(row)
  let backup: RawWorkspaceBackup | null = null
  try {
    backup = await RawWorkspaceBackup.create(backupRoot, input.operationId)
    const restored = await restoreGitCheckpoint(target, row.checkpointRef, {
      backup,
      assertFolderHolds,
      capturedAtMs: row.capturedAt
    })
    if (!restored) {
      throw new Error('checkpoint ref became unavailable during restore')
    }
    // The backup is the only copy of anything the last writes replaced in another folder.
    await assertFolderHolds()
    await backup.cleanup()
    return { ok: true }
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
        partlyRestored = {
          folder: rewindCheckpointPathOffLetter(row.cwd, row.cwd, folderTarget),
          backupDir: rewindCheckpointPathOffLetter(backup.backupDir, row.cwd, folderTarget)
        }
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
