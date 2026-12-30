import type { HistoryManager } from '../../history/storage/history-manager'
import type {
  PendingOutputRecord,
  TakePendingOutputRequest,
  TakePendingOutputResult
} from '../../protocol/daemon-rpc-contract'
import type { DaemonClient } from '../../transport/client/daemon-client'
import type { CheckpointNeeds } from './daemon-checkpoint-needs'

// A snapshot take always uses a sequence number; a gap would fail every later continuity proof.
export function recordsOrPlaceholder(
  drained: PendingOutputRecord[] | undefined
): PendingOutputRecord[] {
  return drained?.length ? drained : [{ kind: 'output', data: '' }]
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
