import type { OrcaRuntimeService } from '../../orca-runtime'
import { callRemoteOwnedServer } from '../federation/remote-owned/remote-owned-calls'
import type { WorkerTransfer } from '../../../../shared/orchestration/transfer/worker-transfer-contract'
import type { TransferEndpoint } from './worker-transfer-endpoints'

const NOTE_TIMEOUT_MS = 15_000

type Side = { endpoint: TransferEndpoint; dispatch: string | null }

/**
 * A worker on a paired server lists its transfers there, where it runs: each server whose worker
 * sent or got this one keeps its record too. A server too old to keep it just lists less.
 */
export async function noteOnServers(
  runtime: OrcaRuntimeService,
  sides: { source: Side; target: Side },
  transfer: WorkerTransfer & { targetKey: string }
): Promise<void> {
  const notes = new Map<
    string,
    { link: Extract<TransferEndpoint, { kind: 'server' }>; dispatch: string }
  >()
  for (const { endpoint, dispatch } of [sides.target, sides.source]) {
    if (endpoint.kind === 'server' && dispatch) {
      notes.set(endpoint.environmentId, { link: endpoint, dispatch })
    }
  }
  for (const { link, dispatch } of notes.values()) {
    await callRemoteOwnedServer(runtime, link.link, {
      method: 'orchestration.workerTransferNote',
      params: { dispatch, transfer },
      timeoutMs: NOTE_TIMEOUT_MS,
      whileLink: ['open']
    }).catch((error: unknown) => {
      console.warn(`[orchestration] ${link.name} did not keep transfer ${transfer.id}:`, error)
    })
  }
}
