import type { HistoryRecoveryFreeze } from './terminal-history-recovery-quarantine'

export type OpenSessionOptions = {
  cwd: string
  cols: number
  rows: number
  recoveryFreeze?: HistoryRecoveryFreeze
  quarantineUnreadableRecovery?: boolean
  startupCommandSent?: boolean
}

export type HistoryManagerOptions = {
  onWriteError?: (sessionId: string, error: Error) => void
  checkpointMaxBytes?: number
  /** The hosting daemon's resize model (client hello): null is xterm's, undefined unknown. */
  resizeModel?: () => string | null | undefined
}

/** not-written: the disk refused it, and a later save tries again. */
export type HistoryCheckpointResult = 'committed' | 'retryable' | 'not-written' | 'unavailable'

export type HistoryCheckpointOptions = {
  pendingOutputSeq?: number
  /** For a caller that tries again itself. */
  tryOnce?: boolean
  /** The saved files stayed missing or unreadable, so this save starts them over. */
  startsOver?: boolean
}

export type HistoryAppendResult = 'ok' | 'checkpoint-due' | 'needs-checkpoint' | 'not-written'
