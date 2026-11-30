import { OrchestrationError } from '../../orchestration-error'
import {
  WORKER_SETTLED_STATES,
  WORKER_TERMINAL_RELEASABLE_ROW_SQL
} from '../../terminal-authority/release/worker-terminal-ownership'
import type { WorkerDispatchState } from '../orchestration-records'
import type { OrchestrationDb } from '../orchestration-db'
import { WORKER_DISPATCH_WORKTREE_EXPR } from './worker-created-worktrees'

/** What a start into an existing workspace asks of it, checked in the transaction that accepts the start. */
export type WorkspaceAdmission = {
  worktreeId: string
  /** No other worker may hold the workspace now, and none may start there until this one lets go. */
  exclusive: boolean
  /** Its writer carries on as this start's rather than adding one: the worker a follow-up continues,
   *  or the worker starting it as a helper. */
  continuing: readonly string[]
  /** A terminal this start reuses: the settled worker that still owns it is the same writer. */
  reusedTerminalHandle?: string
}

type WorkspaceHolder = {
  dispatchId: string
  state: WorkerDispatchState
  terminalHandle: string | null
  releaseState: string | null
  exclusive: number
}

const SETTLED_SQL = WORKER_SETTLED_STATES.map((state) => `'${state}'`).join(', ')

// A worker holds its workspace from acceptance until it settles and Orca has released the terminal it
// still owns; a restart-cut start stays open (start_unknown) until someone settles it. Oldest first.
export const WORKSPACE_HOLDERS_SQL = `SELECT h.dispatch_id AS dispatchId, h.state AS state,
    r.terminal_handle AS terminalHandle, r.release_state AS releaseState, h.exclusive AS exclusive
  FROM (SELECT rowid AS seq, dispatch_id, state,
          COALESCE(CASE WHEN json_valid(start_options)
            THEN json_extract(start_options, '$.exclusiveWorkspace') END, 0) = 1 AS exclusive
          FROM worker_dispatches WHERE ${WORKER_DISPATCH_WORKTREE_EXPR} = ?) h
  LEFT JOIN worker_terminal_resources r ON r.owner_dispatch_id = h.dispatch_id
 WHERE h.state NOT IN (${SETTLED_SQL})
    OR EXISTS (SELECT 1 FROM worker_terminal_resources
                WHERE owner_dispatch_id = h.dispatch_id AND ${WORKER_TERMINAL_RELEASABLE_ROW_SQL})
 ORDER BY h.seq`

/** Refuses, inside the caller's transaction, a start the workspace's current holders keep out. */
export function assertWorkspaceAdmits(db: OrchestrationDb, admission: WorkspaceAdmission): void {
  const statement = db.db.prepare(WORKSPACE_HOLDERS_SQL)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the query selects exactly these columns.
  const rows = statement.all(admission.worktreeId) as WorkspaceHolder[]
  const holders = rows
    .filter((holder) => !admission.continuing.includes(holder.dispatchId))
    .filter(
      (holder) =>
        !(
          admission.reusedTerminalHandle !== undefined &&
          holder.terminalHandle === admission.reusedTerminalHandle &&
          WORKER_SETTLED_STATES.includes(holder.state)
        )
    )
  const blocking = admission.exclusive
    ? holders[0]
    : holders.find((holder) => holder.exclusive === 1)
  if (blocking) {
    throw workspaceReservedError(admission, blocking)
  }
}

/** Whether a Dispatch was started with `exclusiveWorkspace`, so its retry or follow-up keeps it. */
export function startedWithExclusiveWorkspace(db: OrchestrationDb, dispatchId: string): boolean {
  const row = db.db
    .prepare(
      `SELECT 1 FROM worker_dispatches WHERE dispatch_id = ? AND json_valid(start_options)
          AND json_extract(start_options, '$.exclusiveWorkspace') = 1`
    )
    .get(dispatchId)
  return row !== undefined
}

function workspaceReservedError(
  admission: WorkspaceAdmission,
  holder: WorkspaceHolder
): OrchestrationError {
  const { dispatchId } = holder
  const why =
    holder.exclusive === 1
      ? `Dispatch ${dispatchId} was started with --exclusive-workspace and keeps workspace ${admission.worktreeId} to itself`
      : `This --exclusive-workspace start needs workspace ${admission.worktreeId} to itself, and Dispatch ${dispatchId} still holds it`
  const next = WORKER_SETTLED_STATES.includes(holder.state)
    ? `Its worker is ${holder.state} but its terminal is not released yet (${holder.releaseState ?? 'unknown'}). Release it with \`orchestration worker-release --dispatch ${dispatchId}\` (a terminal the user kept open is released only once they allow it), then start again.`
    : `Its worker is ${holder.state}. Wait for it to settle, or stop it with \`orchestration worker-stop --dispatch ${dispatchId}\`, release it, then start again.`
  return new OrchestrationError('workspace_reserved', `${why}. ${next} No effects were applied.`, {
    effectsApplied: false,
    worktreeId: admission.worktreeId,
    dispatchId,
    holderState: holder.state,
    holderExclusive: holder.exclusive === 1
  })
}
