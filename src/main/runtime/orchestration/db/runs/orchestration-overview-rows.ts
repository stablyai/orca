// Electron-free: runs on the orchestration reader thread (or in place for in-memory test DBs).
import type { OrchestrationDbConnection } from '../orchestration-db'
import type { RunRow } from '../orchestration-records'
import { RUN_COLUMNS, selectColumns } from '../row-column-lists'
import { DERIVED_TERMINAL_STATE_SQL } from '../worker-terminal/worker-terminal-inventory-counts'
import { listWorkerTerminalResources } from '../worker-terminal/worker-terminal-listing'
import {
  readWorkerAttentionInputs,
  type WorkerAttentionInput
} from '../worker-terminal/worker-terminal-attention-query'
import type { WorkerTerminalListRow } from '../worker-terminal/worker-terminal-list-page-read'
import type { SqliteBindings } from '../../../../sqlite/sqlite-statement'

export type OrchestrationOverviewRowsArgs = {
  runId?: string
  activeOnly: boolean
  runLimit: number
  workerLimit: number
  recentPerRun: number
}

export type OrchestrationOverviewRows = {
  runs: { run: RunRow; active: boolean }[]
  moreRuns: boolean
  taskCounts: { runId: string; status: string; count: number }[]
  workers: WorkerTerminalListRow[]
  attention: Map<string, WorkerAttentionInput>
  moreWorkers: boolean
  workerDetails: {
    dispatchId: string
    taskTitle: string | null
    orcaSessionId: string | null
    startOptions: string | null
  }[]
  unread: { mailbox: string; count: number }[]
  questions: { id: string; dispatchId: string; recipient: string; text: string }[]
}

const ACTIVE_RUN_SQL = `(
  EXISTS (SELECT 1 FROM tasks t WHERE t.run_id = r.id
    AND t.status IN ('pending', 'ready', 'dispatched', 'blocked'))
  OR EXISTS (SELECT 1 FROM dispatch_contexts d WHERE d.run_id = r.id
    AND d.status IN ('pending', 'dispatched'))
  OR EXISTS (SELECT 1 FROM messages m WHERE m.to_handle = 'run:' || r.id
    AND m.read = 0 AND m.delivery_contract = 'current_delivery')
)`

const OPEN_DISPATCH_SQL = `(d.status IN ('pending', 'dispatched')
  OR (w.dispatch_id IS NOT NULL
    AND COALESCE(${DERIVED_TERMINAL_STATE_SQL}, 'released') NOT IN ('released', 'retained')))`

const RUN_SELECT = `SELECT ${selectColumns(RUN_COLUMNS, 'r')}, ${ACTIVE_RUN_SQL} AS active FROM runs r`

type SelectedRun = RunRow & { active: number }
type Candidate = { position: number; id: string }

function selectRows<Row>(
  connection: OrchestrationDbConnection,
  sql: string,
  ...params: SqliteBindings
): Row[] {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: every SELECT in this file aliases its columns to exactly Row's fields.
  return connection.db.prepare(sql).all(...params) as Row[]
}

export function readOrchestrationOverviewRows(
  connection: OrchestrationDbConnection,
  args: OrchestrationOverviewRowsArgs
): OrchestrationOverviewRows {
  const selected = args.runId
    ? selectRows<SelectedRun>(connection, `${RUN_SELECT} WHERE r.id = ?`, args.runId)
    : selectRows<SelectedRun>(
        connection,
        `${RUN_SELECT} WHERE r.legacy = 0 AND ${ACTIVE_RUN_SQL} ORDER BY r.rowid DESC LIMIT ?`,
        args.runLimit + 1
      )
  const runs = selected.slice(0, args.runLimit)
  const runIds = JSON.stringify(runs.map((run) => run.id))
  const candidates = selectRows<Candidate>(
    connection,
    `SELECT d.rowid AS position, d.id FROM dispatch_contexts d
       LEFT JOIN worker_dispatches w ON w.dispatch_id = d.id
       LEFT JOIN worker_terminal_resources r ON r.owner_dispatch_id = d.id
      WHERE d.run_id IN (SELECT value FROM json_each(?)) AND ${OPEN_DISPATCH_SQL}
      ORDER BY d.rowid DESC LIMIT ?`,
    runIds,
    args.workerLimit + 1
  ).concat(
    args.activeOnly
      ? []
      : selectRows<Candidate>(
          connection,
          `SELECT position, id FROM (
             SELECT d.rowid AS position, d.id,
                    ROW_NUMBER() OVER (PARTITION BY d.run_id ORDER BY d.rowid DESC) AS newest
               FROM dispatch_contexts d WHERE d.run_id IN (SELECT value FROM json_each(?)))
            WHERE newest <= ?`,
          runIds,
          args.recentPerRun
        )
  )
  const dispatchIds = [
    ...new Map(
      candidates.sort((a, b) => b.position - a.position).map((row) => [row.id, row])
    ).keys()
  ]
  const shownIds = dispatchIds.slice(0, args.workerLimit)
  const mailboxes = JSON.stringify([
    ...runs.map((run) => `run:${run.id}`),
    ...shownIds.map((id) => `dispatch:${id}`)
  ])
  return {
    runs: runs.map(({ active, ...run }) => ({ run, active: active === 1 })),
    moreRuns: selected.length > args.runLimit,
    taskCounts: selectRows(
      connection,
      `SELECT run_id AS runId, status, COUNT(*) AS count FROM tasks
        WHERE run_id IN (SELECT value FROM json_each(?)) GROUP BY run_id, status`,
      runIds
    ),
    workers: listWorkerTerminalResources.call(connection, { dispatchIds: shownIds }),
    attention: readWorkerAttentionInputs(connection, shownIds),
    moreWorkers: dispatchIds.length > args.workerLimit,
    workerDetails: selectRows(
      connection,
      `SELECT d.id AS dispatchId, COALESCE(t.display_name, t.task_title) AS taskTitle,
              d.assignee_orca_session_id AS orcaSessionId,
              w.start_options AS startOptions
         FROM dispatch_contexts d
         LEFT JOIN tasks t ON t.id = d.task_id
         LEFT JOIN worker_dispatches w ON w.dispatch_id = d.id
        WHERE d.id IN (SELECT value FROM json_each(?))`,
      JSON.stringify(shownIds)
    ),
    unread: selectRows(
      connection,
      `SELECT to_handle AS mailbox, COUNT(*) AS count FROM messages
        WHERE to_handle IN (SELECT value FROM json_each(?))
          AND read = 0 AND delivery_contract = 'current_delivery'
        GROUP BY to_handle`,
      mailboxes
    ),
    questions: selectRows(
      connection,
      `SELECT q.message_id AS id, q.dispatch_id AS dispatchId, m.to_handle AS recipient,
              m.body AS text
         FROM question_threads q JOIN messages m ON m.id = q.message_id
        WHERE q.status = 'pending' AND q.dispatch_id IN (
          SELECT d.id FROM dispatch_contexts d WHERE d.run_id IN (SELECT value FROM json_each(?)))
        ORDER BY q.created_at, q.rowid`,
      runIds
    )
  }
}
