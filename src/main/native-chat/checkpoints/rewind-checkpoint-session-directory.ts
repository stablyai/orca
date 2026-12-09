import { waitForPromiseWithSignal } from '../../../shared/concurrency/abort-signal-reason'
import { admitTranscriptPath } from '../transcript-discovery/transcript-path-admission'
import {
  ACTIVE_RESTORE_SCOPE_TIMEOUT_MS,
  createRestoreFenceDeadline,
  WorkspaceRestoreWaitTimeoutError
} from './rewind-checkpoint-workspace-scope'
import type { createStructuredAgentSessionRewindCheckpoints } from './rewind-checkpoint-host'

export function checkpointSessionDirectories(
  readHost: Parameters<typeof createStructuredAgentSessionRewindCheckpoints>[0],
  hasActiveRestore: (id: string) => boolean
) {
  const resolveSessionDirectory = async (
    sessionId: string,
    signal?: AbortSignal,
    failClosedOnRestoreTimeout = false
  ): Promise<{ cwd: string; wslDistro: string | null } | null> => {
    if (signal?.aborted) {
      return null
    }
    const { deps } = readHost()
    const record = deps.store.getRecord(sessionId)
    if (!record) {
      return null
    }
    const wslDistro = record.location.wslDistro ?? null
    if (record.launchDirectory) {
      return { cwd: record.launchDirectory, wslDistro }
    }
    if (!deps.resolveWorkspacePath) {
      return null
    }
    const deadline = failClosedOnRestoreTimeout
      ? createRestoreFenceDeadline(signal, ACTIVE_RESTORE_SCOPE_TIMEOUT_MS)
      : null
    try {
      const resolved = deps.resolveWorkspacePath(record.location.workspaceId)
      const waitSignal = deadline?.signal ?? signal
      const cwd = await (waitSignal ? waitForPromiseWithSignal(resolved, waitSignal) : resolved)
      return cwd ? { cwd, wslDistro } : null
    } catch {
      if (deadline?.timedOut() && !signal?.aborted && hasActiveRestore(sessionId)) {
        throw new WorkspaceRestoreWaitTimeoutError()
      }
      return null
    } finally {
      deadline?.cleanup()
    }
  }

  const resolveVibeCheckpointWorkspace = async (
    sessionId: string,
    signal?: AbortSignal,
    knownCwd?: string
  ) => {
    const { deps } = readHost()
    const record = deps.store.getRecord(sessionId)
    if (
      record?.provider !== 'mistral-vibe' ||
      record.location.wslDistro ||
      process.platform === 'win32'
    ) {
      return undefined
    }
    const cwd = knownCwd ?? (await resolveSessionDirectory(sessionId, signal))?.cwd
    if (!cwd || signal?.aborted) {
      return null
    }
    const workspaceRoot = record.launchDirectory
      ? await deps.resolveWorkspacePath?.(record.location.workspaceId).catch(() => null)
      : cwd
    const admitted =
      workspaceRoot && (await admitTranscriptPath(workspaceRoot, cwd).catch(() => null))
    return admitted
      ? { cwd: admitted.path, stateDirectory: deps.journalDatabase.stateDirectory }
      : null
  }

  return { resolveSessionDirectory, resolveVibeCheckpointWorkspace }
}
