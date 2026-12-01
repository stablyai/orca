import {
  WORKER_SETTLED_STATES,
  type WorkerTerminalReleaseState
} from '../../terminal-authority/release/worker-terminal-ownership'
import type { WorkerDispatchState } from '../orchestration-records'
import { dispatchCompletionEpoch } from '../dispatch-context/dispatch-completion-epoch'
import type { OrchestrationDb } from '../orchestration-db'
import { parseWorkerTerminalPriorOwnerIds } from '../pane-key-match'
import { readWorkerTerminalHostScope } from '../../../../../shared/orchestration/workers/worker-terminal-host-scope'
import { failedWorkerOwnsNoTerminal } from './failed-worker-without-terminal'

export type WorkerCreatedWorktree = {
  /** When the newest creating worker's terminal started; a workspace made later at that path is not the worker's. */
  workerStartedAt: number
  /** Every dispatch that used the workspace has released its terminal or settled without one. */
  released: boolean
}

type WorkerWorktreeUseRow = {
  dispatch_id: string
  worktree_id: string
  state: WorkerDispatchState
  effects: string
  terminal_handle: string | null
  updated_at: string
}

type WorkerTerminalRow = {
  origin_dispatch_id: string
  owner_dispatch_id: string
  prior_owner_dispatch_ids: string
  created_at: string
  host_scope: string | null
  worktree_id: string | null
  release_state: WorkerTerminalReleaseState
}

export const WORKER_DISPATCH_WORKTREE_EXPR = `COALESCE(worktree_id, CASE WHEN json_valid(start_options)
  THEN json_extract(start_options, '$.resolvedWorktreeId') END)`

export const WORKER_DISPATCH_WORKTREE_INDEX_SQL = `
  CREATE INDEX IF NOT EXISTS idx_worker_dispatches_worktree
    ON worker_dispatches((${WORKER_DISPATCH_WORKTREE_EXPR}))
    WHERE (${WORKER_DISPATCH_WORKTREE_EXPR}) IS NOT NULL`

/** Workspaces a worker start created, keyed by worktree id. Reused workspaces are never listed. */
export function listWorkerCreatedWorktrees(
  db: OrchestrationDb
): Map<string, WorkerCreatedWorktree> {
  // Local workers live in worker_dispatches; on a federated worker's host they live in remote_dispatch_attachments.
  // A worker still starting in an existing workspace has only its resolved target, not worktree_id yet.
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the query selects exactly these columns.
  const rows = db.db
    .prepare(
      `SELECT dispatch_id, state, effects, agent_terminal_handle AS terminal_handle, updated_at,
              ${WORKER_DISPATCH_WORKTREE_EXPR} AS worktree_id
         FROM worker_dispatches
        WHERE (${WORKER_DISPATCH_WORKTREE_EXPR}) IS NOT NULL
       UNION ALL
       SELECT dispatch_id, state, effects, terminal_handle, updated_at, worktree_id
         FROM remote_dispatch_attachments WHERE worktree_id IS NOT NULL`
    )
    .all() as WorkerWorktreeUseRow[]
  const terminals = readWorkerTerminals(db)
  const uses = new Map<
    string,
    { startedAt: number | null; held: boolean; failedWithoutTerminal: boolean }
  >()
  for (const row of rows) {
    const use = uses.get(row.worktree_id) ?? {
      startedAt: null,
      held: false,
      failedWithoutTerminal: false
    }
    // A start that failed before any terminal existed has no terminal row to release; its settle
    // time stands in for the terminal's start, since the workspace was made before the failure.
    const failedWithoutTerminal =
      failedWorkerOwnsNoTerminal({
        state: row.state,
        agent_terminal_handle: row.terminal_handle
      }) &&
      !terminals.startedAtByOrigin.has(row.dispatch_id) &&
      !terminals.owners.has(row.dispatch_id) &&
      !terminals.handedOff.has(row.dispatch_id)
    const startedAt = failedWithoutTerminal
      ? (dispatchCompletionEpoch(row.updated_at) ?? undefined)
      : terminals.startedAtByOrigin.get(row.dispatch_id)
    if (startedAt !== undefined && workerEffectsCreatedWorktree(row.effects, row.worktree_id)) {
      use.startedAt = Math.max(use.startedAt ?? 0, startedAt)
      use.failedWithoutTerminal ||= failedWithoutTerminal
    }
    // A terminal row speaks for its owner; a dispatch whose terminal moved on, never existed, or was
    // a chat its failed start discarded, holds nothing once settled.
    use.held ||=
      !terminals.owners.has(row.dispatch_id) &&
      ((row.terminal_handle !== null &&
        !terminals.handedOff.has(row.dispatch_id) &&
        !failedWithoutTerminal) ||
        !WORKER_SETTLED_STATES.includes(row.state))
    uses.set(row.worktree_id, use)
  }
  const created = new Map<string, WorkerCreatedWorktree>()
  for (const [worktreeId, use] of uses) {
    if (use.startedAt !== null) {
      created.set(worktreeId, {
        workerStartedAt: use.startedAt,
        released:
          !use.held &&
          (terminals.releasedWorktreeIds.has(worktreeId) || use.failedWithoutTerminal) &&
          !terminals.heldWorktreeIds.has(worktreeId)
      })
    }
  }
  return created
}

function readWorkerTerminals(db: OrchestrationDb): {
  startedAtByOrigin: Map<string, number>
  owners: Set<string>
  handedOff: Set<string>
  releasedWorktreeIds: Set<string>
  heldWorktreeIds: Set<string>
} {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the query selects exactly these columns.
  const rows = db.db
    .prepare(
      `SELECT origin_dispatch_id, owner_dispatch_id, prior_owner_dispatch_ids, created_at,
              host_scope, worktree_id, release_state
         FROM worker_terminal_resources`
    )
    .all() as WorkerTerminalRow[]
  const terminals = {
    startedAtByOrigin: new Map<string, number>(),
    owners: new Set<string>(),
    handedOff: new Set<string>(),
    releasedWorktreeIds: new Set<string>(),
    heldWorktreeIds: new Set<string>()
  }
  for (const row of rows) {
    const startedAt = dispatchCompletionEpoch(row.created_at)
    // An SSH worker's workspace can share its id with one on this machine; only this machine's workers count.
    const hostScope = readWorkerTerminalHostScope(row.host_scope).kind
    if (startedAt !== null && (hostScope === 'absent' || hostScope === 'local')) {
      terminals.startedAtByOrigin.set(row.origin_dispatch_id, startedAt)
    }
    terminals.owners.add(row.owner_dispatch_id)
    for (const dispatchId of parseWorkerTerminalPriorOwnerIds(row.prior_owner_dispatch_ids) ?? []) {
      terminals.handedOff.add(dispatchId)
    }
    // Includes a terminal placed in the workspace before its dispatch recorded the workspace.
    if (row.worktree_id !== null && row.release_state === 'released') {
      terminals.releasedWorktreeIds.add(row.worktree_id)
    } else if (row.worktree_id !== null) {
      terminals.heldWorktreeIds.add(row.worktree_id)
    }
  }
  return terminals
}

/** Whether a worker start's recorded effects created this workspace. */
export function workerEffectsCreatedWorktree(effectsJson: string, worktreeId: string): boolean {
  try {
    const effects: unknown = JSON.parse(effectsJson)
    return (
      Array.isArray(effects) &&
      effects.some(
        (effect) =>
          effect?.kind === 'worktree' &&
          effect.id === worktreeId &&
          (effect.action === 'created_child' || effect.action === 'created_top_level')
      )
    )
  } catch {
    return false
  }
}
