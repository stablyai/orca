// Electron-free: the records behind session-worker and bot linked-worker reads, each one snapshot on the
// orchestration reader thread (or in place for an in-memory database).
import { parseOrcaSessionAddress } from '../../../../../shared/agent-session/identity/orca-session-address'
import { listFederatedDispatchesByIds } from '../../legacy-remote-home/federated-dispatch-store'
import type { OrchestrationDbConnection } from '../orchestration-db'
import type { FederatedDispatchRow } from '../orchestration-records'
import { readSessionPartyRows, type SessionPartyRows } from '../worker-terminal/session-party-rows'
import {
  projectWorkerAttentionInputs,
  readWorkerAttentionInputs,
  type WorkerAttentionFacts
} from '../worker-terminal/worker-terminal-attention-query'
import { listWorkerTerminalResources } from '../worker-terminal/worker-terminal-listing'
import {
  listRemoteDispatchListingByIds,
  type RemoteDispatchListingRow
} from '../remote-owned/remote-dispatch-listing'
import {
  batchReadDispatchWorkerRows,
  batchResolveWorkerLineages,
  type BatchedDispatchWorkerRows
} from './batch-worker-lineage'
import type { WorkerLineage } from './worker-follow-up-lineage'

export type DispatchWorkerListing = {
  rows: ReturnType<typeof listWorkerTerminalResources>
  /** Pre-projected attention facts so raw observation payloads stay off MessagePort. */
  attentionFacts: Map<string, WorkerAttentionFacts>
  federatedDispatches: FederatedDispatchRow[]
  /** These ids that a paired server runs as its own, absent from this Orca's worker tables. */
  remoteDispatches: RemoteDispatchListingRow[]
  chatParties: SessionPartyRows[]
}

/** These Dispatches' worker rows, projected attention, federated rows, and chat-assignee party rows. */
export function readDispatchWorkerListing(
  connection: OrchestrationDbConnection,
  dispatchIds: readonly string[],
  now: number,
  creatorSession?: string
): DispatchWorkerListing {
  const requested = [...new Set(dispatchIds)]
  const rows =
    requested.length > 0
      ? listWorkerTerminalResources.call(connection, { dispatchIds: requested, creatorSession })
      : []
  const localIds = new Set(rows.map((row) => row.dispatchId))
  const remoteDispatches = listRemoteDispatchListingByIds(
    connection,
    requested.filter((id) => !localIds.has(id)),
    creatorSession
  )
  if (rows.length === 0) {
    return {
      rows: [],
      attentionFacts: new Map(),
      federatedDispatches: [],
      remoteDispatches,
      chatParties: []
    }
  }
  const rowIds = rows.map((row) => row.dispatchId)
  const chatSessionIds = rows.flatMap((row) => {
    const chat = row.agentTerminalHandle ? parseOrcaSessionAddress(row.agentTerminalHandle) : null
    return chat ? [chat] : []
  })
  return {
    rows,
    attentionFacts: projectWorkerAttentionInputs(
      readWorkerAttentionInputs(connection, rowIds),
      now
    ),
    federatedDispatches: listFederatedDispatchesByIds.call(connection, rowIds),
    remoteDispatches,
    chatParties:
      chatSessionIds.length > 0 ? readSessionPartyRows.call(connection, chatSessionIds) : []
  }
}

export type WorkerLineageRows = {
  /** Each asked Dispatch's lineage; absent when its records are gone. */
  lineages: Map<string, WorkerLineage>
  /** The newest Dispatches' rows, without Task results. */
  rows: BatchedDispatchWorkerRows
}

/** Each Dispatch's lineage and its newest Dispatch's rows. */
export function readWorkerLineageRows(
  connection: OrchestrationDbConnection,
  dispatchIds: readonly string[]
): WorkerLineageRows {
  const resolved = batchResolveWorkerLineages(connection, dispatchIds)
  const lineages = new Map<string, WorkerLineage>()
  const latest = new Map<string, WorkerLineage['latest']>()
  for (const id of dispatchIds) {
    const lineage = resolved.lineages.get(id)
    if (lineage) {
      lineages.set(id, lineage)
      latest.set(lineage.latest.id, lineage.latest)
    }
  }
  // Only the newest Dispatches cross the thread boundary, not every hop of their chains.
  const rows = batchReadDispatchWorkerRows(connection, [...latest.keys()], {
    existingDispatches: latest,
    includeTaskResults: false,
    compactTasks: true
  })
  return { lineages, rows }
}
