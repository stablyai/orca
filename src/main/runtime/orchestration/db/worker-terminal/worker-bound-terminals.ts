// Terminals that close with a worker: the setup terminal and startup tabs its start opened, and
// terminals its agent created with `orca terminal create`.
import type { OrchestrationDb } from '../orchestration-db'
import { isEquivalentPaneKey, paneKeyMatchSuffix } from '../pane-key-match'
import type { WorkerAutoCloseState } from '#shared/orchestration/workers/worker-auto-close'

export const WORKER_BOUND_TERMINAL_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS worker_bound_terminals (
  terminal_handle TEXT PRIMARY KEY,
  -- The worker's first Dispatch: its terminal resource's origin_dispatch_id.
  dispatch_id     TEXT NOT NULL,
  pane_key        TEXT NOT NULL,
  -- setup, configured_tab or created; no CHECK, so later roles need no table rebuild.
  role            TEXT NOT NULL,
  created_at      TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_worker_bound_terminals_dispatch
  ON worker_bound_terminals(dispatch_id);
`

/** The runtime's live view of a setup terminal; the stored setup_state alone goes stale across a restart. */
export type SetupTerminalLiveness = { isSetupTerminalRunning(handle: string): boolean }

export type WorkerBoundTerminalRole = 'setup' | 'configured_tab' | 'created'

export type WorkerBoundTerminalRow = {
  terminal_handle: string
  dispatch_id: string
  pane_key: string
  role: WorkerBoundTerminalRole
}

export function bindWorkerTerminal(
  db: OrchestrationDb,
  row: {
    dispatchId: string
    terminalHandle: string
    paneKey: string
    role: WorkerBoundTerminalRole
  }
): void {
  db.db
    .prepare(
      `INSERT INTO worker_bound_terminals (terminal_handle, dispatch_id, pane_key, role)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(terminal_handle) DO UPDATE SET dispatch_id = excluded.dispatch_id,
         pane_key = excluded.pane_key, role = excluded.role`
    )
    .run(row.terminalHandle, row.dispatchId, row.paneKey, row.role)
}

export function listWorkerBoundTerminals(
  db: OrchestrationDb,
  dispatchId: string
): WorkerBoundTerminalRow[] {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the projection selects exactly the row type's columns.
  return db.db
    .prepare(
      `SELECT terminal_handle, dispatch_id, pane_key, role FROM worker_bound_terminals
        WHERE dispatch_id = ? ORDER BY created_at`
    )
    .all(dispatchId) as WorkerBoundTerminalRow[]
}

/** The binding of the pane shown, matching a reminted tab id by its leaf as worker resources do. */
export function findWorkerBoundTerminalByPane(
  db: OrchestrationDb,
  paneKey: string
): WorkerBoundTerminalRow | undefined {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the projection selects exactly the row type's columns.
  const candidates = db.db
    .prepare(
      `SELECT terminal_handle, dispatch_id, pane_key, role FROM worker_bound_terminals
        WHERE pane_key = ? OR substr(pane_key, instr(pane_key, ':') + 1) = ?`
    )
    .all(paneKey, paneKeyMatchSuffix(paneKey)) as WorkerBoundTerminalRow[]
  return (
    candidates.find((row) => row.pane_key === paneKey) ??
    candidates.find((row) => isEquivalentPaneKey(row.pane_key, paneKey))
  )
}

/** Whether this call removed the binding: false once Keep open or another close already did. */
export function unbindWorkerTerminal(db: OrchestrationDb, terminalHandle: string): boolean {
  return (
    db.db
      .prepare('DELETE FROM worker_bound_terminals WHERE terminal_handle = ?')
      .run(terminalHandle).changes > 0
  )
}

/** Bound panes inherit their worker's countdown; only the worker's own pane can undo Keep open. */
export function paneAutoCloseState(
  db: OrchestrationDb,
  setupTerminals: SetupTerminalLiveness,
  paneKey: string,
  includeRetention = false
): WorkerAutoCloseState | null | undefined {
  const own = db.terminalListing.getWorkerAutoCloseState(paneKey, includeRetention)
  const bound = own ? undefined : findWorkerBoundTerminalByPane(db, paneKey)
  if (!bound) {
    return own
  }
  // A failed or running setup stays open after its worker closes, so it shows no countdown.
  if (setupBindingOutlivesWorker(db, setupTerminals, bound)) {
    return own
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the projection selects exactly these columns.
  const worker = db.db
    .prepare(
      `SELECT r.pane_key, r.worktree_id, COALESCE(t.display_name, t.task_title) AS name,
              CASE WHEN json_valid(w.start_options)
                THEN json_extract(w.start_options, '$.launch.effective.agent') END AS agent
         FROM worker_terminal_resources r
         LEFT JOIN dispatch_contexts d ON d.id = r.owner_dispatch_id
         LEFT JOIN worker_dispatches w ON w.dispatch_id = r.origin_dispatch_id
         LEFT JOIN tasks t ON t.id = d.task_id
        WHERE r.origin_dispatch_id = ? AND r.pane_key IS NOT NULL
        ORDER BY r.updated_at DESC LIMIT 1`
    )
    .get(bound.dispatch_id) as
    | { pane_key: string; worktree_id: string | null; name: string | null; agent: unknown }
    | undefined
  const state = worker ? db.terminalListing.getWorkerAutoCloseState(worker.pane_key) : null
  return state && !state.kept && worker
    ? {
        ...state,
        boundTo: {
          paneKey: worker.pane_key,
          worktreeId: worker.worktree_id,
          name: worker.name,
          agent: typeof worker.agent === 'string' ? worker.agent : null
        }
      }
    : own
}

/** Keep open on a pane: its own worker keeps everything; a bound pane leaves its worker and stays. */
export function keepPaneOpen(db: OrchestrationDb, paneKey: string): void {
  if (
    db.terminalListing.keepWorkerTerminalOpen(paneKey) > 0 ||
    db.terminalListing.getWorkerAutoCloseState(paneKey)
  ) {
    return
  }
  const bound = findWorkerBoundTerminalByPane(db, paneKey)
  if (bound) {
    unbindWorkerTerminal(db, bound.terminal_handle)
  }
}

const FAILED_SETUP_STATES = new Set(['failed', 'spawn_failed'])

/** Why a setup terminal outlives its worker, or null when it closes with it: a failed setup stays
 *  bound to show its error; one the runtime sees still running leaves the worker and keeps running,
 *  as closing it would cut the install off partway. */
export function setupBindingOutlivesWorker(
  db: OrchestrationDb,
  setupTerminals: SetupTerminalLiveness,
  bound: WorkerBoundTerminalRow
): 'failed' | 'running' | null {
  if (bound.role !== 'setup') {
    return null
  }
  const state = db.workerDispatches.getWorkerDispatch(bound.dispatch_id)?.setup_state ?? ''
  if (FAILED_SETUP_STATES.has(state)) {
    return 'failed'
  }
  return state === 'running' && setupTerminals.isSetupTerminalRunning(bound.terminal_handle)
    ? 'running'
    : null
}
