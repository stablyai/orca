import { ensurePrivateDirAsync } from '../../endpoint/publication/daemon-private-file-modes'
import { clearReplayableTerminalHistorySessionFilesAsync } from './terminal-history-session-files'
import {
  fingerprintTerminalHistorySessionAsync,
  hasTerminalHistoryRecoveryProtectionAsync,
  type ActiveHistoryRecoveryFreeze,
  type HistoryRecoveryFreeze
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

export async function closeTerminalHistorySessionAsync(args: {
  sessionId: string
  dir: string
  exitCode: number
  waitMutations: () => Promise<void>
  onWriteError: (err: unknown) => void
}): Promise<void> {
  await args.waitMutations()
  try {
    await updateTerminalHistoryMetaAsync(args.dir, {
      endedAt: new Date().toISOString(),
      exitCode: args.exitCode
    })
  } catch (err) {
    args.onWriteError(err)
  }
}

export async function markTerminalHistoryWritersEndedAsync(
  openWriters: readonly (readonly [string, { dir: string }])[],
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

export function requireActiveTerminalHistoryRecoveryFreeze(
  sessionId: string,
  recoveryFreeze: HistoryRecoveryFreeze,
  activeFreeze: ActiveHistoryRecoveryFreeze | undefined
): ActiveHistoryRecoveryFreeze {
  if (
    recoveryFreeze.sessionId !== sessionId ||
    activeFreeze?.handle !== recoveryFreeze ||
    activeFreeze.fingerprint === undefined
  ) {
    throw new Error('terminal_history_recovery_freeze_invalid')
  }
  return activeFreeze
}

export function evaluateTerminalHistoryWriterRegistration(args: {
  sessionId: string
  recoveryFreeze: HistoryRecoveryFreeze | undefined
  isProtected: boolean
  hasActiveFreeze: boolean
  requireFreeze: (sessionId: string, freeze: HistoryRecoveryFreeze) => ActiveHistoryRecoveryFreeze
  readFingerprint: () => string | null | undefined
  releaseFreeze: () => void
  abandonFreeze: (freeze?: HistoryRecoveryFreeze) => void
  disableSession: () => void
  onWriteError: (err: unknown) => void
}): boolean {
  if (args.isProtected) {
    args.abandonFreeze(args.recoveryFreeze)
    args.disableSession()
    return false
  }
  if (args.recoveryFreeze) {
    try {
      const activeFreeze = args.requireFreeze(args.sessionId, args.recoveryFreeze)
      if (args.readFingerprint() !== activeFreeze.fingerprint) {
        throw new Error('terminal_history_recovery_generation_changed')
      }
      args.releaseFreeze()
    } catch (err) {
      args.abandonFreeze(args.recoveryFreeze)
      args.onWriteError(err)
      return false
    }
  } else if (args.hasActiveFreeze) {
    return false
  }
  return true
}

export async function prepareOpenedTerminalHistorySessionDir(args: {
  basePath: string
  sessionId: string
  dir: string
  opts: OpenSessionOptions
  activeFreeze: ActiveHistoryRecoveryFreeze
  hostingResizeModel: string | null
  quarantine: () => void
  releaseFreeze: () => void
}): Promise<void> {
  const {
    basePath,
    sessionId,
    dir,
    opts,
    activeFreeze,
    hostingResizeModel,
    quarantine,
    releaseFreeze
  } = args
  if (opts.quarantineUnreadableRecovery) {
    quarantine()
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
