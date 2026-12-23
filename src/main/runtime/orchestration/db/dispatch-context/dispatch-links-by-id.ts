// The columns that place a Dispatch under the chat that created it. A bot's chats tree re-reads only the
// Dispatches a change touched, by id, instead of its whole history.
import { STRUCTURED_WORKER_INCARNATION_PREFIX } from '../../terminal-authority/structured-sessions/structured-worker-incarnation'
import type { DispatchContextRow } from '../orchestration-records'
import type { OrchestrationDb } from '../orchestration-db'
import { exposeUtcTimestamp } from '../utc-timestamp'
import type { CreatedDispatch } from './dispatch-context-store'

/** A Dispatch with who created it and who runs it, so a worker's own workers trace back to its creator. */
export type DispatchCreatorLink = CreatedDispatch & {
  status: DispatchContextRow['status']
  assigneeOrcaSessionId: string | null
  reassigned?: true
  assigneePaneKey: string | null
  worktreeId: string | null
  /** Epoch ms it settled, else when it was created. */
  at: number
  /** Epoch ms it was created. */
  startedAt: number
  /** Whether it has a completion time on record: a settled row without one (written by an early failure
   *  path; adopted legacy runs are kept) has only its creation in `at`. */
  completedAtKnown: boolean
  /** Why it failed; 'stopped' when the user stopped it. */
  lastFailure: string | null
  /** Its Task's title, else display name; null for neither. */
  title: string | null
  /** The paired server that runs it as its own (worker-start --on); null for this Orca's. */
  serverEnvironmentId: string | null
  /** The paired host running a federated dispatch whose worker record lives here; null for local. */
  workerHostEnvironmentId: string | null
  /** The agent the server named for it; null for this Orca's, whose worker record names it. */
  serverAgent: string | null
}

export const DISPATCH_LINK_COLUMNS = `d.id, d.status, d.last_failure, d.creator_orca_session_id, d.creator_pane_key,
  CASE WHEN d.process_incarnation = '${STRUCTURED_WORKER_INCARNATION_PREFIX}' || d.assignee_orca_session_id
    THEN EXISTS (SELECT 1 FROM dispatch_contexts prior
      WHERE prior.assignee_orca_session_id = d.assignee_orca_session_id
        AND prior.process_incarnation = d.process_incarnation AND prior.rowid < d.rowid)
    ELSE 0 END AS reassigned,
  d.assignee_orca_session_id, d.assignee_pane_key, COALESCE(w.worktree_id, r.worktree_id, f.remote_worktree_id) AS worktree_id,
  COALESCE(d.completed_at, d.created_at) AS at, d.created_at, d.completed_at,
  COALESCE(t.task_title, t.display_name) AS title,
  NULL AS server_environment_id, f.environment_id AS worker_host_environment_id, NULL AS server_agent`
export const DISPATCH_LINK_JOINS = `LEFT JOIN worker_dispatches w INDEXED BY idx_worker_dispatches_dispatch_worktree ON w.dispatch_id = d.id
  LEFT JOIN worker_terminal_resources r INDEXED BY idx_worker_terminal_resources_owner_worktree ON r.owner_dispatch_id = d.id
  LEFT JOIN federated_dispatches f ON f.dispatch_id = d.id
  LEFT JOIN tasks t INDEXED BY idx_tasks_id_title ON t.id = d.task_id`

/** A Dispatch a paired server runs as its own, in DISPATCH_LINK_COLUMNS' shape. It stops running here
 *  once it is terminal there (`isRemoteDispatchTerminal`), abandoned here, or its server's link closed
 *  (a re-made pairing or a removed server): nothing will report it again. Its workers' own Dispatches
 *  are the server's, so it names no assignee. */
const REMOTE_ACTIVE = `rd.status IN ('pending', 'dispatched')`
const REMOTE_LIVE = `(${REMOTE_ACTIVE} AND rd.task_settled_here <> 2
  AND (rd.worker_state IS NULL OR rd.worker_state NOT IN ('succeeded', 'failed', 'stopped', 'abandoned'))
  AND rl.state IS NOT 'closed')`
export const REMOTE_DISPATCH_LINK_COLUMNS = `rd.dispatch_id AS id,
  CASE WHEN ${REMOTE_LIVE} OR NOT ${REMOTE_ACTIVE} THEN rd.status
    WHEN rd.worker_state = 'succeeded' THEN 'completed' ELSE 'failed' END AS status,
  CASE WHEN rd.task_settled_here = 2 THEN 'abandoned'
    WHEN rd.worker_state IN ('stopped', 'abandoned') THEN rd.worker_state
    WHEN ${REMOTE_ACTIVE} AND rl.state = 'closed' THEN 'server_unlinked'
    ELSE rd.last_failure END AS last_failure,
  rd.creator_orca_session_id, rd.creator_pane_key,
  0 AS reassigned, NULL AS assignee_orca_session_id, NULL AS assignee_pane_key, rd.worktree_id,
  CASE WHEN ${REMOTE_LIVE} THEN rd.created_at ELSE rd.updated_at END AS at, rd.created_at,
  CASE WHEN ${REMOTE_LIVE} THEN NULL ELSE rd.updated_at END AS completed_at,
  COALESCE(t.task_title, t.display_name) AS title,
  rd.environment_id AS server_environment_id, NULL AS worker_host_environment_id, rd.agent AS server_agent`
export const REMOTE_DISPATCH_LINK_JOINS = `LEFT JOIN tasks t INDEXED BY idx_tasks_id_title ON t.id = rd.task_id
  LEFT JOIN remote_run_links rl ON rl.conversation_id = rd.conversation_id`

function sqliteUtcMs(value: unknown): number {
  // Either datetime('now') (UTC, no zone) or an ISO string with its own zone.
  const ms = typeof value === 'string' ? Date.parse(exposeUtcTimestamp(value) ?? value) : Number.NaN
  return Number.isFinite(ms) ? ms : 0
}

const textOrNull = (value: unknown): string | null => (typeof value === 'string' ? value : null)

export function dispatchLinkRows(rows: unknown[]): DispatchCreatorLink[] {
  return rows.flatMap((row) =>
    typeof row === 'object' && row !== null && 'id' in row && typeof row.id === 'string'
      ? [
          {
            id: row.id,
            ...('reassigned' in row && row.reassigned === 1 ? { reassigned: true as const } : {}),
            // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the column's CHECK constraint limits it to DispatchContextRow's statuses.
            status: ('status' in row ? row.status : 'pending') as DispatchContextRow['status'],
            creatorOrcaSessionId: textOrNull(
              'creator_orca_session_id' in row ? row.creator_orca_session_id : null
            ),
            creatorPaneKey: textOrNull('creator_pane_key' in row ? row.creator_pane_key : null),
            assigneeOrcaSessionId: textOrNull(
              'assignee_orca_session_id' in row ? row.assignee_orca_session_id : null
            ),
            assigneePaneKey: textOrNull('assignee_pane_key' in row ? row.assignee_pane_key : null),
            worktreeId: textOrNull('worktree_id' in row ? row.worktree_id : null),
            at: sqliteUtcMs('at' in row ? row.at : null),
            startedAt: sqliteUtcMs('created_at' in row ? row.created_at : null),
            completedAtKnown: sqliteUtcMs('completed_at' in row ? row.completed_at : null) > 0,
            lastFailure: textOrNull('last_failure' in row ? row.last_failure : null),
            title: textOrNull('title' in row ? row.title : null),
            serverEnvironmentId: textOrNull(
              'server_environment_id' in row ? row.server_environment_id : null
            ),
            workerHostEnvironmentId: textOrNull(
              'worker_host_environment_id' in row ? row.worker_host_environment_id : null
            ),
            serverAgent: textOrNull('server_agent' in row ? row.server_agent : null)
          }
        ]
      : []
  )
}

const DISPATCH_LINKS_BY_IDS_SQL = `
  SELECT ${DISPATCH_LINK_COLUMNS} FROM dispatch_contexts d ${DISPATCH_LINK_JOINS}
  WHERE d.id IN (SELECT value FROM json_each(?1))
  UNION ALL
  SELECT ${REMOTE_DISPATCH_LINK_COLUMNS} FROM remote_dispatches rd ${REMOTE_DISPATCH_LINK_JOINS}
  WHERE rd.dispatch_id IN (SELECT value FROM json_each(?1))`

export const DISPATCH_LINKS_CREATED_BY_SESSIONS_SQL = `
  SELECT ${DISPATCH_LINK_COLUMNS} FROM dispatch_contexts d ${DISPATCH_LINK_JOINS}
  WHERE d.creator_orca_session_id IN (SELECT value FROM json_each(?1))
  UNION ALL
  SELECT ${REMOTE_DISPATCH_LINK_COLUMNS} FROM remote_dispatches rd ${REMOTE_DISPATCH_LINK_JOINS}
  WHERE rd.creator_orca_session_id IN (SELECT value FROM json_each(?1))`

export const DISPATCH_LINKS_CREATED_BY_PANES_SQL = `
  SELECT ${DISPATCH_LINK_COLUMNS} FROM dispatch_contexts d ${DISPATCH_LINK_JOINS}
  WHERE d.creator_pane_key IN (SELECT value FROM json_each(?1))
  UNION ALL
  SELECT ${REMOTE_DISPATCH_LINK_COLUMNS} FROM remote_dispatches rd ${REMOTE_DISPATCH_LINK_JOINS}
  WHERE rd.creator_pane_key IN (SELECT value FROM json_each(?1))`

/** These Dispatches, as `listDispatchLinksCreatedByAny` reads them; an unknown id is left out. */
export function listDispatchLinksByIds(
  this: OrchestrationDb,
  dispatchIds: readonly string[]
): DispatchCreatorLink[] {
  return dispatchIds.length === 0
    ? []
    : dispatchLinkRows(this.db.prepare(DISPATCH_LINKS_BY_IDS_SQL).all(JSON.stringify(dispatchIds)))
}

export type DispatchLinksByIdMethods = { listDispatchLinksByIds: typeof listDispatchLinksByIds }

export function attachDispatchLinksById(ctor: { prototype: object }): void {
  Object.assign(ctor.prototype, { listDispatchLinksByIds })
}

/** The newest Dispatch any of these sessions was assigned, whoever created it. */
export function latestDispatchOfSessions(
  db: OrchestrationDb,
  sessionIds: readonly string[]
): string | null {
  const row = db.db
    .prepare(
      `SELECT id FROM dispatch_contexts
       WHERE assignee_orca_session_id IN (${sessionIds.map(() => '?').join(', ')})
       ORDER BY rowid DESC LIMIT 1`
    )
    .get(...sessionIds) as { id: string } | undefined
  return row?.id ?? null
}
