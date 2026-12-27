import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { potentiallyLiveRemoteAttachmentSql } from '../orchestration/db/federation/remote-attachment-liveness'
import type { OrchestrationDb } from '../orchestration/db/orchestration-db'
import type { DispatchContextRow } from '../orchestration/db/orchestration-records'
import { parseWorkerTerminalPriorOwnerIds } from '../orchestration/db/pane-key-match'
import type { WorkerTerminalResourceRow } from '../orchestration/terminal-authority/release/worker-terminal-ownership'
import { agentSenderPaneFacts as paneFacts } from './agent-sender-execution-facts'
import type { AgentSenderPane } from './agent-sender-live-panes'
import { tolerant } from './agent-sender-row-decoding'

export type WorkerHistoryDispatchRow = Pick<
  DispatchContextRow,
  | 'id'
  | 'status'
  | 'assignee_handle'
  | 'assignee_pane_key'
  | 'assignee_orca_session_id'
  | 'follow_up_of_dispatch_id'
  | 'process_incarnation'
  | 'host_scope'
  | 'launch_token_hash'
>

export type WorkerHistoryOwnedResourceRow = Pick<
  WorkerTerminalResourceRow,
  | 'owner_dispatch_id'
  | 'pane_key'
  | 'process_incarnation'
  | 'host_scope'
  | 'ownership_state'
  | 'release_state'
  | 'retained_reason'
>

type WorkerHistoryPaneResourceRow = WorkerHistoryOwnedResourceRow &
  Pick<WorkerTerminalResourceRow, 'origin_dispatch_id' | 'prior_owner_dispatch_ids'>

export type RemoteWorker = {
  identity: string
  paneKey: string
  dispatchActor?: true
  homePeerFingerprint: string
}

/** What one live pane contributes, from its three indexed reads. */
export type PaneSlice = {
  facts: string
  candidates: string[]
  former: [string, WorkerHistoryOwnedResourceRow][]
  remote: RemoteWorker[]
}

const LINEAGE_DISPATCH_COLUMNS =
  'id, status, assignee_handle, assignee_pane_key, assignee_orca_session_id, follow_up_of_dispatch_id, process_incarnation, host_scope, launch_token_hash'
const OWNED_RESOURCE_COLUMNS =
  'owner_dispatch_id, pane_key, process_incarnation, host_scope, ownership_state, release_state, retained_reason'
const PANE_RESOURCE_COLUMNS = `${OWNED_RESOURCE_COLUMNS}, origin_dispatch_id, prior_owner_dispatch_ids`

const remoteRow = lazyZodSchema(() =>
  z.object({
    dispatchId: z.string(),
    homePeerFingerprint: z.string(),
    processIncarnation: z.string().nullable()
  })
)
const batchRemoteRow = lazyZodSchema(() =>
  z.object({
    paneKey: z.string(),
    dispatchId: z.string(),
    homePeerFingerprint: z.string(),
    processIncarnation: z.string().nullable()
  })
)
const assignedRow = lazyZodSchema(() => z.object({ id: z.string(), handle: z.string().nullable() }))
const batchAssignedRow = lazyZodSchema(() =>
  z.object({ paneKey: z.string(), id: z.string(), handle: z.string().nullable() })
)

// Explicit projections keep every statement cached by SyncDatabase; the active and
// potentially-live predicates match the partial indexes so no read scans historical rows.
export const AGENT_SENDER_PANE_READS = {
  resources: `SELECT ${PANE_RESOURCE_COLUMNS} FROM worker_terminal_resources WHERE pane_key = ?`,
  assigned: `SELECT id, assignee_handle AS handle FROM dispatch_contexts
    WHERE assignee_pane_key = ? AND status IN ('pending', 'dispatched')`,
  attachments: `SELECT dispatch_id AS dispatchId, home_peer_fingerprint AS homePeerFingerprint,
      process_incarnation AS processIncarnation
    FROM remote_dispatch_attachments WHERE pane_key = ? AND ${potentiallyLiveRemoteAttachmentSql()}`
} as const

export const AGENT_SENDER_PANE_BATCH_READS = {
  resources: `SELECT ${PANE_RESOURCE_COLUMNS} FROM worker_terminal_resources
    WHERE pane_key IS NOT NULL AND pane_key IN (SELECT value FROM json_each(?))`,
  assigned: `SELECT assignee_pane_key AS paneKey, id, assignee_handle AS handle FROM dispatch_contexts
    WHERE assignee_pane_key IS NOT NULL AND assignee_pane_key IN (SELECT value FROM json_each(?))
      AND status IN ('pending', 'dispatched')`,
  attachments: `SELECT pane_key AS paneKey, dispatch_id AS dispatchId,
      home_peer_fingerprint AS homePeerFingerprint, process_incarnation AS processIncarnation
    FROM remote_dispatch_attachments
    WHERE pane_key IS NOT NULL AND pane_key IN (SELECT value FROM json_each(?))
      AND ${potentiallyLiveRemoteAttachmentSql()}`
} as const

export const AGENT_SENDER_LINEAGE_READS = {
  dispatchById: `SELECT ${LINEAGE_DISPATCH_COLUMNS} FROM dispatch_contexts WHERE id = ?`,
  dispatchesByIds: `SELECT ${LINEAGE_DISPATCH_COLUMNS} FROM dispatch_contexts
    WHERE id IN (SELECT value FROM json_each(?))`,
  dispatchesRecursive: `WITH RECURSIVE chain(id) AS (
      SELECT value FROM json_each(?)
      UNION
      SELECT d.follow_up_of_dispatch_id
        FROM dispatch_contexts d
        JOIN chain c ON d.id = c.id
       WHERE d.follow_up_of_dispatch_id IS NOT NULL
    )
    SELECT ${LINEAGE_DISPATCH_COLUMNS}
      FROM dispatch_contexts
     WHERE id IN (SELECT id FROM chain)`,
  ownedResourceByOwner: `SELECT ${OWNED_RESOURCE_COLUMNS} FROM worker_terminal_resources
    WHERE owner_dispatch_id = ?`,
  ownedResourcesByOwners: `SELECT ${OWNED_RESOURCE_COLUMNS} FROM worker_terminal_resources
    WHERE owner_dispatch_id IN (SELECT value FROM json_each(?))`
} as const

/** The worker still runs this very execution: its terminal is held and was recorded on this
 *  process. A missing incarnation proves nothing. */
export function holdsWorker(
  resource: WorkerHistoryOwnedResourceRow,
  pane: AgentSenderPane
): boolean {
  return (
    resource.ownership_state !== 'released' &&
    resource.release_state !== 'released' &&
    resource.retained_reason !== 'identity_unproven' &&
    resource.process_incarnation !== null &&
    resource.process_incarnation === pane.processIncarnation
  )
}

function groupByPaneKey<T>(rows: readonly T[], keyOf: (row: T) => string | null): Map<string, T[]> {
  const grouped = new Map<string, T[]>()
  for (const row of rows) {
    const key = keyOf(row)
    if (key === null) {
      continue
    }
    const bucket = grouped.get(key)
    if (bucket) {
      bucket.push(row)
    } else {
      grouped.set(key, [row])
    }
  }
  return grouped
}

function buildPaneSlice(
  pane: AgentSenderPane,
  resources: readonly WorkerHistoryPaneResourceRow[],
  assigned: readonly { id: string; handle: string | null }[],
  attachments: readonly {
    dispatchId: string
    homePeerFingerprint: string
    processIncarnation: string | null
  }[]
): PaneSlice {
  const candidates = new Set<string>()
  const former: [string, WorkerHistoryOwnedResourceRow][] = []
  for (const row of resources) {
    if (!holdsWorker(row, pane)) {
      continue
    }
    // A malformed list loses only that row's former owners, as the release path tolerates it.
    const priors = parseWorkerTerminalPriorOwnerIds(row.prior_owner_dispatch_ids) ?? []
    for (const id of [row.owner_dispatch_id, row.origin_dispatch_id, ...priors]) {
      candidates.add(id)
    }
    former.push(...priors.map((id): [string, WorkerHistoryOwnedResourceRow] => [id, row]))
  }
  // Before its terminal is recorded, an active Dispatch counts only on the execution it names.
  for (const row of assigned) {
    if (row.handle === pane.handle) {
      candidates.add(row.id)
    }
  }
  const remote = attachments.flatMap((attachment) =>
    attachment.processIncarnation && attachment.processIncarnation === pane.processIncarnation
      ? [
          {
            identity: `dispatch:${attachment.dispatchId}`,
            paneKey: pane.paneKey,
            homePeerFingerprint: attachment.homePeerFingerprint
          }
        ]
      : []
  )
  return { facts: paneFacts(pane), candidates: [...candidates], former, remote }
}

export function readWorkerHistoryPaneSlices(
  db: OrchestrationDb,
  panes: readonly AgentSenderPane[],
  onPaneReads: (count: number) => void
): [string, PaneSlice][] {
  if (panes.length === 0) {
    return []
  }
  onPaneReads(3)
  if (panes.length === 1) {
    const pane = panes[0]!
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: PANE_RESOURCE_COLUMNS names every field of WorkerHistoryPaneResourceRow.
    const resources = db.db
      .prepare(AGENT_SENDER_PANE_READS.resources)
      .all(pane.paneKey) as WorkerHistoryPaneResourceRow[]
    const assigned = tolerant(
      assignedRow,
      db.db.prepare(AGENT_SENDER_PANE_READS.assigned).all(pane.paneKey)
    )
    const attachments = tolerant(
      remoteRow,
      db.db.prepare(AGENT_SENDER_PANE_READS.attachments).all(pane.paneKey)
    )
    return [[pane.paneKey, buildPaneSlice(pane, resources, assigned, attachments)]]
  }
  const paneKeysJson = JSON.stringify(panes.map((pane) => pane.paneKey))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: PANE_RESOURCE_COLUMNS names every field of WorkerHistoryPaneResourceRow.
  const resources = db.db
    .prepare(AGENT_SENDER_PANE_BATCH_READS.resources)
    .all(paneKeysJson) as WorkerHistoryPaneResourceRow[]
  const assigned = tolerant(
    batchAssignedRow,
    db.db.prepare(AGENT_SENDER_PANE_BATCH_READS.assigned).all(paneKeysJson)
  )
  const attachments = tolerant(
    batchRemoteRow,
    db.db.prepare(AGENT_SENDER_PANE_BATCH_READS.attachments).all(paneKeysJson)
  )
  const resourcesByPane = groupByPaneKey(resources, (row) => row.pane_key)
  const assignedByPane = groupByPaneKey(assigned, (row) => row.paneKey)
  const attachmentsByPane = groupByPaneKey(attachments, (row) => row.paneKey)
  return panes.map((pane) => [
    pane.paneKey,
    buildPaneSlice(
      pane,
      resourcesByPane.get(pane.paneKey) ?? [],
      assignedByPane.get(pane.paneKey) ?? [],
      attachmentsByPane.get(pane.paneKey) ?? []
    )
  ])
}

export function readWorkerHistoryLineageDispatches(
  db: OrchestrationDb,
  ids: readonly string[],
  recursive: boolean,
  onLineageRead: () => void
): Map<string, WorkerHistoryDispatchRow> {
  if (ids.length === 0) {
    return new Map()
  }
  onLineageRead()
  if (!recursive && ids.length === 1) {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: LINEAGE_DISPATCH_COLUMNS names every field of WorkerHistoryDispatchRow.
    const row = db.db.prepare(AGENT_SENDER_LINEAGE_READS.dispatchById).get(ids[0]!) as
      | WorkerHistoryDispatchRow
      | undefined
    return row ? new Map([[row.id, row]]) : new Map()
  }
  const sql = recursive
    ? AGENT_SENDER_LINEAGE_READS.dispatchesRecursive
    : AGENT_SENDER_LINEAGE_READS.dispatchesByIds
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: LINEAGE_DISPATCH_COLUMNS names every field of WorkerHistoryDispatchRow.
  const rows = db.db.prepare(sql).all(JSON.stringify(ids)) as WorkerHistoryDispatchRow[]
  return new Map(rows.map((row) => [row.id, row]))
}

export function readWorkerHistoryOwnedResources(
  db: OrchestrationDb,
  ids: readonly string[],
  onLineageRead: () => void
): Map<string, WorkerHistoryOwnedResourceRow> {
  if (ids.length === 0) {
    return new Map()
  }
  onLineageRead()
  if (ids.length === 1) {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: OWNED_RESOURCE_COLUMNS names every field of WorkerHistoryOwnedResourceRow.
    const row = db.db.prepare(AGENT_SENDER_LINEAGE_READS.ownedResourceByOwner).get(ids[0]!) as
      | WorkerHistoryOwnedResourceRow
      | undefined
    return row ? new Map([[row.owner_dispatch_id, row]]) : new Map()
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: OWNED_RESOURCE_COLUMNS names every field of WorkerHistoryOwnedResourceRow.
  const rows = db.db
    .prepare(AGENT_SENDER_LINEAGE_READS.ownedResourcesByOwners)
    .all(JSON.stringify(ids)) as WorkerHistoryOwnedResourceRow[]
  return new Map(rows.map((row) => [row.owner_dispatch_id, row]))
}
