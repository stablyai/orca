import { hasTerminalHistoryRecoveryProtectionAsync } from '../storage/terminal-history-recovery-quarantine'
import { readTerminalHistoryMetaAsync } from '../storage/terminal-history-metadata'
import { getDeferredSessionTreeRemoval } from '../storage/terminal-history-session-tombstone'
import { isValidTerminalHistorySize } from './terminal-history-dimensions'
import type { ColdRestoreReplayWriter } from './cold-restore-replay-writer'
import type { PendingOutputRecord } from '../../protocol/daemon-rpc-contract'

export type RestorableHistoryProbe =
  | { status: 'none' }
  | { status: 'restorable'; sessionId: string }
  | { status: 'unreadable'; sessionId: string }

export async function replayIncrementalLogBatches(
  replay: ColdRestoreReplayWriter,
  batches: readonly { records: readonly PendingOutputRecord[] }[]
): Promise<boolean> {
  for (const batch of batches) {
    for (const record of batch.records) {
      if (record.kind === 'output') {
        if (!(await replay.write(record.data))) {
          return false
        }
      } else if (record.kind === 'resize') {
        if (!isValidTerminalHistorySize(record.cols, record.rows)) {
          return false
        }
        await replay.resize(record.cols, record.rows)
      } else {
        await replay.clearScrollback()
      }
    }
  }
  return true
}

export async function probeRestorableTerminalHistoryAsync(
  basePath: string,
  sessionId: string
): Promise<RestorableHistoryProbe> {
  if (getDeferredSessionTreeRemoval(basePath, sessionId)) {
    return { status: 'none' }
  }
  if (await hasTerminalHistoryRecoveryProtectionAsync(basePath, sessionId)) {
    return { status: 'unreadable', sessionId }
  }
  const metaRead = await readTerminalHistoryMetaAsync(basePath, sessionId)
  if (metaRead.status === 'unreadable') {
    return { status: 'unreadable', sessionId }
  }
  if (metaRead.status === 'missing' || metaRead.meta.endedAt !== null) {
    return { status: 'none' }
  }
  return { status: 'restorable', sessionId }
}
