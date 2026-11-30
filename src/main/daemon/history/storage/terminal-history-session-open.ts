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
  writeTerminalHistoryMetaAsync
} from './terminal-history-metadata'
import type { OpenSessionOptions } from './terminal-history-manager-options'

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
