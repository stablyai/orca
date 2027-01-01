import type { HistoryManager } from '../../history/storage/history-manager'
import type {
  PendingOutputRecord,
  TakePendingOutputRequest,
  TakePendingOutputResult
} from '../../protocol/daemon-rpc-contract'
import type { ColdRestoreInfo } from '../../history/restoration/terminal-history-cold-restore-info'
import type { DaemonClient } from '../../transport/client/daemon-client'
import type { CheckpointNeeds } from './daemon-checkpoint-needs'

// A snapshot take always uses a sequence number; a gap would fail every later continuity proof.
export function recordsOrPlaceholder(
  drained: PendingOutputRecord[] | undefined
): PendingOutputRecord[] {
  return drained?.length ? drained : [{ kind: 'output', data: '' }]
}

/** The last take of this shell that the files include. A higher number is an earlier shell's. */
export function lastSavedTake(
  files: Pick<ColdRestoreInfo, 'lastReadSeq' | 'pendingOutputSeq'> | null,
  previousSeq: number
): number {
  const saved = files?.lastReadSeq ?? files?.pendingOutputSeq ?? 0
  return saved > previousSeq ? 0 : saved
}

export async function takeOutput(
  parts: {
    client: Pick<DaemonClient, 'request'>
    historyManager: HistoryManager | null
    needs: CheckpointNeeds
  },
  payload: TakePendingOutputRequest['payload']
): Promise<TakePendingOutputResult | null> {
  try {
    return await parts.client.request('takePendingOutput', payload)
  } catch (error) {
    // The daemon may have drained records this reply lost; appending past that gap makes the log unreadable.
    if (parts.historyManager?.hasWriter(payload.sessionId)) {
      parts.needs.oweAfterGap(payload.sessionId)
    }
    throw error
  }
}
