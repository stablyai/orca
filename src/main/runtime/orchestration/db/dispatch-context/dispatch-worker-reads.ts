// Electron-free: the records behind session-worker and bot linked-worker reads, each one snapshot on the
// orchestration reader thread (or in place for an in-memory database).
import { ORCHESTRATION_SESSION_WORKERS_LIMIT } from '#shared/orchestration-session-workers'
import { parseOrcaSessionAddress } from '#shared/agent-session/identity/orca-session-address'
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
  batchReadDispatchWorkerRows,
  batchResolveWorkerLineages,
  type BatchedDispatchWorkerRows
} from './batch-worker-lineage'
import {
  listDispatchesCreatedByAny,
  type StreamSessionRows
} from './dispatches-created-by-any-read'
import type { SessionDispatches } from '../remote-owned/remote-session-workers'
import type { WorkerLineage } from './worker-follow-up-lineage'

export type DispatchWorkerSelector =
  | { dispatchIds: readonly string[] }
  | { session: string; connectorOnly: boolean }

export type DispatchWorkerListing = {
  paired?: SessionDispatches['paired']
  rows: ReturnType<typeof listWorkerTerminalResources>
  /** Pre-projected attention facts so raw observation payloads stay off MessagePort. */
  attentionFacts: Map<string, WorkerAttentionFacts>
  federatedDispatches: FederatedDispatchRow[]
  chatParties: SessionPartyRows[]
}

/** These Dispatches' worker rows, projected attention, federated rows, and chat-assignee party rows. */
export function readDispatchWorkerListing(
  connection: OrchestrationDbConnection,
  selector: DispatchWorkerSelector & { now: number },
  stream?: StreamSessionRows
): DispatchWorkerListing {
  const { dispatchIds, paired } =
    'dispatchIds' in selector
      ? { dispatchIds: selector.dispatchIds, paired: undefined }
      : listDispatchesCreatedByAny(
          connection,
          { ...selector, stream },
          ORCHESTRATION_SESSION_WORKERS_LIMIT
        )
  const rows =
    dispatchIds.length > 0
      ? listWorkerTerminalResources(connection, { dispatchIds: [...dispatchIds] })
      : []
  if (rows.length === 0) {
    return {
      paired,
      rows: [],
      attentionFacts: new Map(),
      federatedDispatches: [],
      chatParties: []
    }
  }
  const rowIds = rows.map((row) => row.dispatchId)
  const chatSessionIds = rows.flatMap((row) => {
    const chat = row.agentTerminalHandle ? parseOrcaSessionAddress(row.agentTerminalHandle) : null
    return chat ? [chat] : []
  })
  return {
    paired,
    rows,
    attentionFacts: projectWorkerAttentionInputs(
      readWorkerAttentionInputs(connection, rowIds),
      selector.now
    ),
    federatedDispatches: listFederatedDispatchesByIds(connection, rowIds),
    chatParties: chatSessionIds.length > 0 ? readSessionPartyRows(connection, chatSessionIds) : []
  }
}

export type WorkerLineageRows = {
  /** Each asked Dispatch's lineage; absent when its records are gone. */
  lineages: Map<string, WorkerLineage>
  /** Direct claims of the asked Dispatches, separate from terminal custody transfers. */
  followUpIds: Map<string, string>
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
  const followUpIds = new Map<string, string>()
  const latest = new Map<string, WorkerLineage['latest']>()
  for (const id of dispatchIds) {
    const claimed = resolved.followUps.get(id)
    if (claimed) {
      followUpIds.set(id, claimed.id)
    }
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
  return { lineages, followUpIds, rows }
}
