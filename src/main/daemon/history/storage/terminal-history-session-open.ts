import { ensurePrivateDirAsync } from '../../endpoint/publication/daemon-private-file-modes'
import { clearReplayableTerminalHistorySessionFilesAsync } from './terminal-history-session-files'
import {
  fingerprintTerminalHistorySessionAsync,
  hasTerminalHistoryRecoveryProtectionAsync,
  quarantineTerminalHistorySession,
  type ActiveHistoryRecoveryFreeze
} from './terminal-history-recovery-quarantine'
import {
  newTerminalHistoryMeta,
  stampTerminalHistoryResizeModelAsync,
  updateTerminalHistoryMetaAsync,
  writeTerminalHistoryMetaAsync
} from './terminal-history-metadata'
import type { TerminalSnapshot } from '../../protocol/terminal-snapshot'
import type { TerminalHistorySessionWriter } from './terminal-history-session-writer'
import type {
  HistoryCheckpointResult,
  OpenSessionOptions
} from './terminal-history-manager-options'

export async function runTerminalHistoryCheckpoint(args: {
  sessionId: string
  writer: TerminalHistorySessionWriter
  snapshot: TerminalSnapshot
  opts?: { pendingOutputSeq?: number }
  resizeModel: string | null | undefined
  onRetryableError?: (sessionId: string, error: Error) => void
  onWriteError: (sessionId: string, err: unknown) => void
}): Promise<HistoryCheckpointResult> {
  const { sessionId, writer, snapshot, opts, resizeModel, onRetryableError, onWriteError } = args
  try {
    const checkpoint = await writer.checkpoint(snapshot, opts)
    if (checkpoint.result === 'committed' && resizeModel !== undefined) {
      await stampTerminalHistoryResizeModelAsync(writer.dir, resizeModel)
    }
    if (checkpoint.result === 'retryable') {
      onRetryableError?.(sessionId, checkpoint.error)
    }
    return checkpoint.result
  } catch (err) {
    onWriteError(sessionId, err)
    return 'unavailable'
  }
}

export async function markTerminalHistoryWritersEndedAsync(
  openWriters: ReadonlyArray<readonly [string, { dir: string }]>,
  onError: (sessionId: string) => void
): Promise<void> {
  for (const [sessionId, writer] of openWriters) {
    try {
      await updateTerminalHistoryMetaAsync(writer.dir, {
        endedAt: new Date().toISOString(),
        exitCode: null
      })
    } catch {
      onError(sessionId)
    }
  }
}

export async function prepareOpenedTerminalHistorySessionDir(args: {
  basePath: string
  sessionId: string
  dir: string
  opts: OpenSessionOptions
  activeFreeze: ActiveHistoryRecoveryFreeze
  hostingResizeModel: string | null
  releaseFreeze: () => void
}): Promise<void> {
  const { basePath, sessionId, dir, opts, activeFreeze, hostingResizeModel, releaseFreeze } = args
  if (opts.quarantineUnreadableRecovery) {
    quarantineTerminalHistorySession(basePath, sessionId, activeFreeze.fingerprint ?? null)
  } else if (await hasTerminalHistoryRecoveryProtectionAsync(basePath, sessionId)) {
    throw new Error('terminal_history_recovery_protected')
  } else if (
    (await fingerprintTerminalHistorySessionAsync(basePath, sessionId)) !== activeFreeze.fingerprint
  ) {
    throw new Error('terminal_history_recovery_generation_changed')
  }
  releaseFreeze()
  await ensurePrivateDirAsync(dir)
  await writeTerminalHistoryMetaAsync(dir, newTerminalHistoryMeta(opts, hostingResizeModel))
  if (!opts.quarantineUnreadableRecovery) {
    await clearReplayableTerminalHistorySessionFilesAsync(dir)
  }
}
