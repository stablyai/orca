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
import { listDispatchesCreatedByAny } from './dispatches-created-by-any-read'
import type { WorkerLineage } from './worker-follow-up-lineage'

export type DispatchWorkerSelector =
  | { dispatchIds: readonly string[] }
  /** With `query`, the session's Dispatches of any age whose title matches. */
  | { session: string; connectorOnly: boolean; query?: string }

function sessionDispatchIds(
  connection: OrchestrationDbConnection,
  { session, connectorOnly, query }: Extract<DispatchWorkerSelector, { session: string }>
): string[] {
  // Every open Dispatch plus the recent limit; filter connector workers after so an open one is never cut.
  return listDispatchesCreatedByAny(
    connection,
    { orcaSessionIds: [session], paneKeys: [] },
    ORCHESTRATION_SESSION_WORKERS_LIMIT,
    query
  ).flatMap((dispatch) =>
    !connectorOnly || dispatch.creatorTurnSource === 'connector' ? [dispatch.id] : []
  )
}

export type DispatchWorkerListing = {
  rows: ReturnType<typeof listWorkerTerminalResources>
  /** Pre-projected attention facts so raw observation payloads stay off MessagePort. */
  attentionFacts: Map<string, WorkerAttentionFacts>
  federatedDispatches: FederatedDispatchRow[]
  chatParties: SessionPartyRows[]
}

/** These Dispatches' worker rows, projected attention, federated rows, and chat-assignee party rows. */
export function readDispatchWorkerListing(
  connection: OrchestrationDbConnection,
  selector: DispatchWorkerSelector & { now: number }
): DispatchWorkerListing {
  const dispatchIds =
    'dispatchIds' in selector ? selector.dispatchIds : sessionDispatchIds(connection, selector)
  const rows =
    dispatchIds.length > 0
      ? listWorkerTerminalResources(connection, { dispatchIds: [...dispatchIds] })
      : []
  if (rows.length === 0) {
    return {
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
