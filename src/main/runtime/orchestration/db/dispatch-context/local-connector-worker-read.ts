// Electron-free: targeted local connector-worker lookup for bot deep links, without sharing any
// recency cap with paired-server `remote_dispatches` or scanning the parent chat's full history.
import { ORCA_SESSION_ADDRESS_PREFIX } from '#shared/agent-session/identity/orca-session-address-prefix'
import { isStructuredWorkerHandle } from '#shared/orchestration/workers/structured-worker-handle'
import { STRUCTURED_WORKER_INCARNATION_PREFIX } from '../../terminal-authority/structured-sessions/structured-worker-incarnation'
import type { OrchestrationDbConnection } from '../orchestration-db'
import { WORKER_TERMINAL_HANDED_ON_TO_SQL } from '../worker-terminal/worker-terminal-inventory-counts'
import { CURRENT_WORKER_TERMINAL_RESOURCE_ORDER_SQL } from '../worker-terminal/worker-terminal-resource-selection'

type LocalConnectorWorkerResource = {
  terminal_handle: string
  pane_key: string | null
  process_incarnation: string | null
  worktree_id: string | null
  host_scope: string | null
}

type LocalConnectorWorkerCandidate = {
  dispatchId: string
  dispatchHostScope: string | null
  rawAgentTerminalHandle: string | null
  worktreeId: string | null
  handedOn: boolean
  isFederated: boolean
  ownedResource: LocalConnectorWorkerResource | null
  handleResource: LocalConnectorWorkerResource | null
}

type LocalConnectorWorkerLookupArgs = {
  creatorSessionId: string
  workerSessionId: string
  structuredHandle: string | null
}

// Indexed by the target worker's session/handle/incarnation first so parent chats with large
// histories stay O(1) and paired-server `remote_dispatches` never evict local workers.
export const LOCAL_CONNECTOR_WORKER_CANDIDATES_SQL = `WITH matched_handles AS (
  SELECT ?5 AS handle WHERE ?5 IS NOT NULL
  UNION
  SELECT terminal_handle AS handle
    FROM worker_terminal_resources
   WHERE process_incarnation = ?4 AND process_incarnation IS NOT NULL
), candidate_ids AS (
  SELECT id
    FROM dispatch_contexts
   WHERE assignee_orca_session_id = ?2 AND assignee_orca_session_id IS NOT NULL
  UNION
  SELECT id
    FROM dispatch_contexts
   WHERE assignee_handle = ?3
  UNION
  SELECT dispatch_id AS id
    FROM worker_dispatches
   WHERE agent_terminal_handle = ?3 AND agent_terminal_handle IS NOT NULL
  UNION
  SELECT owner_dispatch_id AS id
    FROM worker_terminal_resources
   WHERE process_incarnation = ?4 AND process_incarnation IS NOT NULL
  UNION
  SELECT d.id
    FROM matched_handles h
    CROSS JOIN dispatch_contexts d INDEXED BY idx_dispatch_assignee_handle
      ON d.assignee_handle = h.handle
  UNION
  SELECT w.dispatch_id AS id
    FROM matched_handles h
    CROSS JOIN worker_dispatches w INDEXED BY idx_worker_dispatches_agent_terminal_handle
      ON w.agent_terminal_handle = h.handle AND w.agent_terminal_handle IS NOT NULL
)
SELECT d.id AS dispatch_id,
       d.host_scope AS dispatch_host_scope,
       COALESCE(w.agent_terminal_handle, d.assignee_handle) AS raw_agent_terminal_handle,
       COALESCE(w.worktree_id, r.worktree_id) AS worktree_id,
       ${WORKER_TERMINAL_HANDED_ON_TO_SQL} AS handed_on_to,
       EXISTS (
         SELECT 1 FROM federated_dispatches f WHERE f.dispatch_id = d.id
       ) AS is_federated,
       r.terminal_handle AS owned_terminal_handle,
       r.pane_key AS owned_pane_key,
       r.process_incarnation AS owned_process_incarnation,
       r.worktree_id AS owned_worktree_id,
       r.host_scope AS owned_host_scope
  FROM candidate_ids c
  CROSS JOIN dispatch_contexts d ON d.id = c.id
  LEFT JOIN worker_dispatches w ON w.dispatch_id = d.id
  LEFT JOIN worker_terminal_resources r ON r.owner_dispatch_id = d.id
 WHERE d.creator_orca_session_id = ?1
   AND d.creator_turn_source = 'connector'
 ORDER BY d.created_at DESC, d.rowid DESC, d.id DESC`

const CURRENT_RESOURCE_BY_HANDLE_SQL = `SELECT terminal_handle, pane_key, process_incarnation, worktree_id, host_scope
  FROM worker_terminal_resources
 WHERE terminal_handle = ?
 ${CURRENT_WORKER_TERMINAL_RESOURCE_ORDER_SQL}`

type CandidateSqlRow = {
  dispatch_id: string
  dispatch_host_scope: string | null
  raw_agent_terminal_handle: string | null
  worktree_id: string | null
  handed_on_to: string | null
  is_federated: number
  owned_terminal_handle: string | null
  owned_pane_key: string | null
  owned_process_incarnation: string | null
  owned_worktree_id: string | null
  owned_host_scope: string | null
}

/** Local connector-started Dispatches targeting `workerSessionId`, newest first. */
export function readLocalConnectorWorkerCandidates(
  connection: OrchestrationDbConnection,
  args: LocalConnectorWorkerLookupArgs
): LocalConnectorWorkerCandidate[] {
  const chatAddress = `${ORCA_SESSION_ADDRESS_PREFIX}${args.workerSessionId}`
  const structuredIncarnation = `${STRUCTURED_WORKER_INCARNATION_PREFIX}${args.workerSessionId}`
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: LOCAL_CONNECTOR_WORKER_CANDIDATES_SQL projects every column of CandidateSqlRow.
  const rows = connection.db
    .prepare(LOCAL_CONNECTOR_WORKER_CANDIDATES_SQL)
    .all(
      args.creatorSessionId,
      args.workerSessionId,
      chatAddress,
      structuredIncarnation,
      args.structuredHandle
    ) as CandidateSqlRow[]
  if (rows.length === 0) {
    return []
  }
  const handleResources = new Map<string, LocalConnectorWorkerResource | null>()
  const readHandleResource = (handle: string): LocalConnectorWorkerResource | null => {
    if (handleResources.has(handle)) {
      return handleResources.get(handle) ?? null
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: CURRENT_RESOURCE_BY_HANDLE_SQL projects every column of LocalConnectorWorkerResource.
    const row = connection.db.prepare(CURRENT_RESOURCE_BY_HANDLE_SQL).get(handle) as
      | LocalConnectorWorkerResource
      | undefined
    const resolved = row ?? null
    handleResources.set(handle, resolved)
    return resolved
  }
  return rows.map((row) => {
    const ownedResource =
      row.owned_terminal_handle !== null
        ? {
            terminal_handle: row.owned_terminal_handle,
            pane_key: row.owned_pane_key,
            process_incarnation: row.owned_process_incarnation,
            worktree_id: row.owned_worktree_id,
            host_scope: row.owned_host_scope
          }
        : null
    const rawHandle = row.raw_agent_terminal_handle
    const handleResource =
      rawHandle &&
      isStructuredWorkerHandle(rawHandle) &&
      ownedResource?.terminal_handle !== rawHandle
        ? readHandleResource(rawHandle)
        : null
    return {
      dispatchId: row.dispatch_id,
      dispatchHostScope: row.dispatch_host_scope,
      rawAgentTerminalHandle: rawHandle,
      worktreeId: row.worktree_id,
      handedOn: row.handed_on_to !== null,
      isFederated: row.is_federated === 1,
      ownedResource,
      handleResource
    }
  })
}
