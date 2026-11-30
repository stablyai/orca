import { OrchestrationError } from '../../orchestration-error'
import {
  WORKER_SETTLED_STATES,
  WORKER_TERMINAL_RELEASABLE_ROW_SQL
} from '../../terminal-authority/release/worker-terminal-ownership'
import type { WorkerDispatchState } from '../orchestration-records'
import type { OrchestrationDb } from '../orchestration-db'
import { WORKER_DISPATCH_WORKTREE_EXPR } from './worker-created-worktrees'

/** What a start asks of the workspace it lands in, checked again in the transaction that accepts it. */
export type WorkspaceAdmission = {
  /** Unset for a workspace the start creates: nothing can hold it yet. */
  worktreeId?: string
  /** No other worker may hold the workspace now, and none may start there until this one lets go. */
  exclusive: boolean
  /** The worker a follow-up continues: its writer carries on as this start's. */
  continuing?: string
  /** A terminal this start reuses: the settled worker that still owns it is the same writer. */
  reusedTerminalHandle?: string
  /** The Dispatch a retry replaces: an exclusive one stays exclusive. */
  retryOf?: string
}

type WorkspaceHolder = {
  /** 0: a worker this Orca started; 1: one a paired Orca attached here (legacy federation). */
  source: number
  dispatchId: string
  state: WorkerDispatchState
  terminalHandle: string | null
  releaseState: string | null
  exclusive: number
}

const SETTLED_SQL = WORKER_SETTLED_STATES.map((state) => `'${state}'`).join(', ')

// A worker holds its workspace from acceptance until it settles and Orca has released the terminal it
// still owns; a restart-cut start stays open (start_unknown) until someone settles it. A worker a paired
// Orca attached here (legacy federation) holds it the same way. Oldest first.
export const WORKSPACE_HOLDERS_SQL = `SELECT source, dispatchId, state, terminalHandle, releaseState, exclusive FROM (
  SELECT 0 AS source, h.seq AS seq, h.dispatch_id AS dispatchId, h.state AS state,
      r.terminal_handle AS terminalHandle, r.release_state AS releaseState, h.exclusive AS exclusive
    FROM (SELECT rowid AS seq, dispatch_id, state,
            COALESCE(CASE WHEN json_valid(start_options)
              THEN json_extract(start_options, '$.exclusiveWorkspace') END, 0) = 1 AS exclusive
            FROM worker_dispatches WHERE ${WORKER_DISPATCH_WORKTREE_EXPR} = ?) h
    LEFT JOIN worker_terminal_resources r ON r.owner_dispatch_id = h.dispatch_id
   WHERE h.state NOT IN (${SETTLED_SQL})
      OR EXISTS (SELECT 1 FROM worker_terminal_resources
                  WHERE owner_dispatch_id = h.dispatch_id AND ${WORKER_TERMINAL_RELEASABLE_ROW_SQL})
  UNION ALL
  SELECT 1, a.rowid, a.dispatch_id, a.state, a.terminal_handle, NULL, 0
    FROM remote_dispatch_attachments a
   WHERE a.worktree_id = ? AND (a.state NOT IN (${SETTLED_SQL})
      OR EXISTS (SELECT 1 FROM worker_terminal_resources
                  WHERE owner_dispatch_id = a.dispatch_id AND ${WORKER_TERMINAL_RELEASABLE_ROW_SQL}))
) ORDER BY source, seq`

/**
 * Refuses a start the workspace's current holders keep out, and says whether the start is exclusive:
 * asked for, or carried on from the exclusive worker it continues, replaces or reuses the terminal of.
 * Read-only; the accepting transaction calls it again so the answer holds through the insert.
 */
export function assertWorkspaceAdmits(db: OrchestrationDb, admission: WorkspaceAdmission): boolean {
  const inherited = [admission.retryOf, admission.continuing].some(
    (id) => id !== undefined && startedWithExclusiveWorkspace(db, id)
  )
  if (admission.worktreeId === undefined) {
    return admission.exclusive || inherited
  }
  const statement = db.db.prepare(WORKSPACE_HOLDERS_SQL)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the query selects exactly these columns.
  const rows = statement.all(admission.worktreeId, admission.worktreeId) as WorkspaceHolder[]
  const sameWriter = (holder: WorkspaceHolder) =>
    holder.dispatchId === admission.continuing ||
    (admission.reusedTerminalHandle !== undefined &&
      holder.terminalHandle === admission.reusedTerminalHandle &&
      WORKER_SETTLED_STATES.includes(holder.state))
  const exclusive =
    admission.exclusive ||
    inherited ||
    rows.some((holder) => sameWriter(holder) && holder.exclusive === 1)
  const others = rows.filter((holder) => !sameWriter(holder))
  const blocking = exclusive ? others[0] : others.find((holder) => holder.exclusive === 1)
  if (blocking) {
    throw workspaceReservedError(admission.worktreeId, blocking)
  }
  return exclusive
}

/** The accepting transaction's check: whether the start it is about to insert is exclusive. */
export function admitWorkspaceStart(
  db: OrchestrationDb,
  start: { workspaceAdmission?: WorkspaceAdmission; followUpOf?: string; retryOf?: string }
): boolean {
  return start.workspaceAdmission
    ? assertWorkspaceAdmits(db, {
        ...start.workspaceAdmission,
        continuing: start.followUpOf,
        retryOf: start.retryOf
      })
    : false
}

/** The start options as stored, marked when the start is exclusive. */
export function storedStartOptions(startOptions: unknown, exclusive: boolean): string {
  if (!exclusive) {
    return JSON.stringify(startOptions)
  }
  const base = typeof startOptions === 'object' && startOptions !== null ? startOptions : {}
  return JSON.stringify({ ...base, exclusiveWorkspace: true })
}

/** A start that made its workspace holds it once the id is published, before provisioning. */
export function recordCreatedWorkspace(
  db: OrchestrationDb,
  dispatchId: string,
  worktreeId: string
): void {
  db.db
    .prepare(
      `UPDATE worker_dispatches
          SET start_options = json_set(start_options, '$.resolvedWorktreeId', ?)
        WHERE dispatch_id = ? AND worktree_id IS NULL AND json_valid(start_options)`
    )
    .run(worktreeId, dispatchId)
}

/** Whether a Dispatch was started with `exclusiveWorkspace`. */
export function startedWithExclusiveWorkspace(db: OrchestrationDb, dispatchId: string): boolean {
  const row = db.db
    .prepare(
      `SELECT 1 FROM worker_dispatches WHERE dispatch_id = ? AND json_valid(start_options)
          AND json_extract(start_options, '$.exclusiveWorkspace') = 1`
    )
    .get(dispatchId)
  return row !== undefined
}

/**
 * A worker a paired Orca attaches here names its workspace before its agent starts, in one transaction
 * with the admission check, so it neither joins an exclusive holder nor slips past an exclusive start.
 */
export function reserveRemoteAttachmentWorkspace(
  db: OrchestrationDb,
  dispatchId: string,
  worktreeId: string
): void {
  db.db.exec('BEGIN IMMEDIATE')
  try {
    assertWorkspaceAdmits(db, { worktreeId, exclusive: false, continuing: dispatchId })
    db.db
      .prepare(
        `UPDATE remote_dispatch_attachments SET worktree_id = ?, updated_at = datetime('now')
          WHERE dispatch_id = ? AND state = 'starting'`
      )
      .run(worktreeId, dispatchId)
    db.db.exec('COMMIT')
  } catch (error) {
    db.db.exec('ROLLBACK')
    throw error
  }
}

function workspaceReservedError(worktreeId: string, holder: WorkspaceHolder): OrchestrationError {
  const { dispatchId } = holder
  const why =
    holder.exclusive === 1
      ? `Dispatch ${dispatchId} was started with --exclusive-workspace and keeps workspace ${worktreeId} to itself`
      : `This start is exclusive and needs workspace ${worktreeId} to itself, but Dispatch ${dispatchId} still holds it`
  const next =
    holder.source === 1
      ? attachedHolderNext(holder)
      : WORKER_SETTLED_STATES.includes(holder.state)
        ? `Its worker is ${holder.state} but its terminal is not released yet (${holder.releaseState ?? 'unknown'}). Release it with \`orchestration worker-release --dispatch ${dispatchId}\` (a terminal the user kept open is released only once they allow it), then start again.`
        : `Its worker is ${holder.state}. Wait for it to settle, or stop it with \`orchestration worker-stop --dispatch ${dispatchId}\`, release it, then start again.`
  return new OrchestrationError('workspace_reserved', `${why}. ${next} No effects were applied.`, {
    effectsApplied: false,
    worktreeId,
    dispatchId,
    holderState: holder.state,
    holderExclusive: holder.exclusive === 1
  })
}

// What a paired Orca can still do about a worker it attached here, by the states its stop and release accept.
function attachedHolderNext(holder: WorkspaceHolder): string {
  if (WORKER_SETTLED_STATES.includes(holder.state)) {
    return `A paired Orca attached that worker here; it is ${holder.state} but its terminal is not released yet. Release it from that Orca, then start again.`
  }
  if (holder.state === 'ready' || holder.state === 'start_unknown') {
    return `A paired Orca attached that worker here (${holder.state}); stop it from that Orca, release it, then start again.`
  }
  return holder.state === 'starting'
    ? 'A paired Orca is still starting that worker here, and it holds the workspace until that start settles.'
    : `A paired Orca is stopping that worker here (${holder.state}), and it holds the workspace until that stop settles.`
}
