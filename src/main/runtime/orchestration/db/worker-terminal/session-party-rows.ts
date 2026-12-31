import { OrchestrationStore } from '../orchestration-store'
import type { OrchestrationDbConnection } from '../orchestration-db'
import { selectColumns, WORKER_TERMINAL_RESOURCE_COLUMNS } from '../row-column-lists'
import { CURRENT_WORKER_TERMINAL_RESOURCE_ORDER_SQL } from './worker-terminal-resource-selection'
import { STRUCTURED_WORKER_INCARNATION_PREFIX } from '../../terminal-authority/structured-sessions/structured-worker-incarnation'
import type { WorkerTerminalResourceRow } from '../../terminal-authority/release/worker-terminal-ownership'

export type SessionPartyRows = {
  sessionId: string
  resource: WorkerTerminalResourceRow | null
  recordedWorker: boolean
}

type SessionPartyMatch = {
  session_index: number
  recorded_worker: number
} & (WorkerTerminalResourceRow | { id: null })

const RECORDED_WORKER_SQL = `EXISTS (
  SELECT 1 FROM dispatch_contexts d
  WHERE d.assignee_orca_session_id = s.value
    AND d.process_incarnation = '${STRUCTURED_WORKER_INCARNATION_PREFIX}' || s.value
)`

// Skip ordinary chats. Without a resource, the WHERE clause already proved the Dispatch exists.
const SESSION_PARTY_ROWS_SQL = `
  SELECT s.key AS session_index, ${selectColumns(WORKER_TERMINAL_RESOURCE_COLUMNS, 'r')},
    CASE WHEN r.id IS NULL THEN 1 ELSE ${RECORDED_WORKER_SQL} END AS recorded_worker
  FROM json_each(?1) AS s
  LEFT JOIN worker_terminal_resources r ON r.rowid = (
    SELECT rowid FROM worker_terminal_resources
    WHERE process_incarnation = '${STRUCTURED_WORKER_INCARNATION_PREFIX}' || s.value
    ${CURRENT_WORKER_TERMINAL_RESOURCE_ORDER_SQL}
  )
  WHERE r.id IS NOT NULL OR ${RECORDED_WORKER_SQL}`

/** For each session, what `getWorkerTerminalResourceByProcessIncarnation` and
 *  `hasRecordedStructuredWorkerSession` read for it. */
export function readSessionPartyRows(
  connection: OrchestrationDbConnection,
  sessionIds: readonly string[]
): SessionPartyRows[] {
  const sessions = [...new Set(sessionIds)]
  if (sessions.length === 0) {
    return []
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: json_each supplies the index. A non-null id identifies a full resource row.
  const rows = connection.db
    .prepare(SESSION_PARTY_ROWS_SQL)
    .all(JSON.stringify(sessions)) as SessionPartyMatch[]
  // Keep misses in the batch so the caller won't query them again individually.
  const result = sessions.map<SessionPartyRows>((sessionId) => ({
    sessionId,
    resource: null,
    recordedWorker: false
  }))
  for (const row of rows) {
    const party = result[row.session_index]
    party.recordedWorker = row.recorded_worker === 1
    if (row.id !== null) {
      const { session_index: _index, recorded_worker: _recorded, ...resource } = row
      party.resource = resource
    }
  }
  return result
}

export class SessionPartyStore extends OrchestrationStore {
  readSessionPartyRows(sessionIds: readonly string[]): SessionPartyRows[] {
    return readSessionPartyRows(this.orchestration, sessionIds)
  }
}
