import type { PendingOutputRecord } from '../../protocol/daemon-rpc-contract'
import type { HistoryRecoveryFreeze } from './terminal-history-recovery-quarantine'

export type OpenSessionOptions = {
  cwd: string
  cols: number
  rows: number
  recoveryFreeze?: HistoryRecoveryFreeze
  quarantineUnreadableRecovery?: boolean
}

export type HistoryManagerOptions = {
  onWriteError?: (sessionId: string, error: Error) => void
  checkpointMaxBytes?: number
  /** The hosting daemon's resize model (client hello): null is xterm's, undefined unknown. */
  resizeModel?: () => string | null | undefined
}

/** not-written: the disk refused it, and the next save tries again. */
export type HistoryCheckpointResult = 'committed' | 'retryable' | 'not-written' | 'unavailable'

export type HistoryCheckpointOptions = {
  pendingOutputSeq?: number
  /** Kept in the app if the disk refuses the save; absent when only the live screen holds them. */
  drainedRecords?: PendingOutputRecord[]
}

export type HistoryAppendResult = 'ok' | 'checkpoint-due' | 'needs-checkpoint' | 'not-written'
