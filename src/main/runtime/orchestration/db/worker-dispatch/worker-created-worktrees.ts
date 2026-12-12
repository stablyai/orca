import {
  WORKER_SETTLED_STATES,
  type WorkerTerminalReleaseState
} from '../../terminal-authority/release/worker-terminal-ownership'
import type { WorkerDispatchState } from '../orchestration-records'
import { dispatchCompletionEpoch } from '../dispatch-context/dispatch-completion-epoch'
import type { OrchestrationDbConnection } from '../orchestration-db'
import { parseWorkerTerminalPriorOwnerIds } from '../pane-key-match'
import {
  readCreatedWorktreeEffect,
  resolveCreatedWorkerStartedAt
} from '../../terminal-authority/release/terminal-less-worker-release'
import { readWorkerTerminalHostScope } from '../../../../../shared/orchestration/workers/worker-terminal-host-scope'

export type WorkerCreatedWorktree = {
  /** When the newest creating worker (or its terminal) started; a workspace made later at that path is not the worker's. */
  workerStartedAt: number
  /** Every dispatch that used the workspace has released its terminal or been released without one. */
  released: boolean
}

type WorkerWorktreeUseRow = {
  dispatch_id: string
  worktree_id: string
  state: WorkerDispatchState
  stage: string
  created_at: string
  completed_at: string | null
  /** A remote attachment records no completion; each of its state changes stamps this. */
  remote_updated_at: string | null
  host_scope: string | null
  effects: string
  terminal_handle: string | null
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

/** Workspaces a worker start created, keyed by worktree id. Pass `worktreeIds` to seek only those targets. */
export function listWorkerCreatedWorktrees(
  db: OrchestrationDbConnection,
  worktreeIds?: readonly string[]
): Map<string, WorkerCreatedWorktree> {
  const scopedWorktreeIds = worktreeIds ? [...new Set(worktreeIds)] : null
  if (scopedWorktreeIds && scopedWorktreeIds.length === 0) {
    return new Map()
  }
  // Local workers live in worker_dispatches; on a federated worker's host they live in remote_dispatch_attachments.
  // A worker still starting in an existing workspace has only its resolved target, not worktree_id yet.
  const rows = readWorkerWorktreeUseRows(db, scopedWorktreeIds)
  if (rows.length === 0) {
    return new Map()
  }
  const terminals = readWorkerTerminals(db, scopedWorktreeIds, rows)
  const uses = new Map<
    string,
    { startedAt: number | null; held: boolean; releasedWithoutTerminal: boolean }
  >()
  for (const row of rows) {
    const ownsTerminal = terminals.owners.has(row.dispatch_id)
    const createdEffect = readCreatedWorktreeEffect(row.effects, row.worktree_id)
    // A remote/SSH dispatch can share a repo ID and path with a local checkout; skip it before adding holds or timestamps.
    if (!ownsTerminal && !terminals.origins.has(row.dispatch_id)) {
      const hostScope = readWorkerTerminalHostScope(createdEffect?.hostScope ?? row.host_scope).kind
      if (hostScope !== 'absent' && hostScope !== 'local') {
        continue
      }
    }
    const use = uses.get(row.worktree_id) ?? {
      startedAt: null,
      held: false,
      releasedWithoutTerminal: false
    }
    const createdWorktree = createdEffect !== null
    if (createdEffect) {
      const startedAt = resolveCreatedWorkerStartedAt(row, createdEffect, terminals)
      if (startedAt !== undefined) {
        use.startedAt = Math.max(use.startedAt ?? 0, startedAt)
      }
    }
    if (ownsTerminal) {
      // A sibling holding an unreleased terminal with worktree_id NULL still holds this workspace.
      use.held ||= terminals.heldOwners.has(row.dispatch_id)
    } else {
      const handedOff = terminals.handedOff.has(row.dispatch_id)
      const settled = WORKER_SETTLED_STATES.includes(row.state)
      const releasedTerminalLess =
        createdWorktree && row.stage === 'released' && row.terminal_handle === null && settled
      if (releasedTerminalLess) {
        use.releasedWithoutTerminal = true
      }
      // A terminal row speaks for its owner; a handed-off dispatch is spoken for by its successor.
      // A terminal-less creator holds its workspace until released; non-creating dispatches hold nothing once settled.
      use.held ||=
        !handedOff &&
        (row.terminal_handle !== null || !settled || (createdWorktree && row.stage !== 'released'))
    }
    uses.set(row.worktree_id, use)
  }
  const created = new Map<string, WorkerCreatedWorktree>()
  for (const [worktreeId, use] of uses) {
    if (use.startedAt !== null) {
      created.set(worktreeId, {
        workerStartedAt: use.startedAt,
        released:
          !use.held &&
          (terminals.releasedWorktreeIds.has(worktreeId) || use.releasedWithoutTerminal) &&
          !terminals.heldWorktreeIds.has(worktreeId)
      })
    }
  }
  return created
}

function readWorkerWorktreeUseRows(
  db: OrchestrationDbConnection,
  scopedWorktreeIds: readonly string[] | null
): WorkerWorktreeUseRow[] {
  if (scopedWorktreeIds === null) {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the query selects exactly these columns.
    return db.db
      .prepare(
        `SELECT w.dispatch_id, w.state, w.stage, w.created_at, d.completed_at,
                NULL AS remote_updated_at, d.host_scope,
                w.effects, w.agent_terminal_handle AS terminal_handle,
                (${WORKER_DISPATCH_WORKTREE_EXPR}) AS worktree_id
           FROM worker_dispatches AS w
           LEFT JOIN dispatch_contexts AS d ON d.id = w.dispatch_id
          WHERE (${WORKER_DISPATCH_WORKTREE_EXPR}) IS NOT NULL
            AND NOT EXISTS (SELECT 1 FROM federated_dispatches fd WHERE fd.dispatch_id = w.dispatch_id)
         UNION ALL
         SELECT dispatch_id, state, stage, created_at, NULL AS completed_at,
                updated_at AS remote_updated_at, NULL AS host_scope,
                effects, terminal_handle, worktree_id
           FROM remote_dispatch_attachments WHERE worktree_id IS NOT NULL`
      )
      .all() as WorkerWorktreeUseRow[]
  }
  const worktreeJson = JSON.stringify(scopedWorktreeIds)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the query selects exactly these columns.
  return db.db
    .prepare(
      `SELECT w.dispatch_id, w.state, w.stage, w.created_at, d.completed_at,
              NULL AS remote_updated_at, d.host_scope,
              w.effects, w.agent_terminal_handle AS terminal_handle,
              (${WORKER_DISPATCH_WORKTREE_EXPR}) AS worktree_id
         FROM json_each(?) AS target
         CROSS JOIN worker_dispatches AS w
           ON (${WORKER_DISPATCH_WORKTREE_EXPR}) = target.value
         LEFT JOIN dispatch_contexts AS d ON d.id = w.dispatch_id
        WHERE NOT EXISTS (SELECT 1 FROM federated_dispatches fd WHERE fd.dispatch_id = w.dispatch_id)
       UNION ALL
       SELECT r.dispatch_id, r.state, r.stage, r.created_at, NULL AS completed_at,
              r.updated_at AS remote_updated_at, NULL AS host_scope,
              r.effects, r.terminal_handle, r.worktree_id
         FROM json_each(?) AS target
         CROSS JOIN remote_dispatch_attachments AS r
           ON r.worktree_id = target.value`
    )
    .all(worktreeJson, worktreeJson) as WorkerWorktreeUseRow[]
}

function readWorkerTerminalRows(
  db: OrchestrationDbConnection,
  scopedWorktreeIds: readonly string[] | null,
  useRows: readonly WorkerWorktreeUseRow[]
): WorkerTerminalRow[] {
  if (scopedWorktreeIds === null) {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the query selects exactly these columns.
    return db.db
      .prepare(
        `SELECT origin_dispatch_id, owner_dispatch_id, prior_owner_dispatch_ids, created_at,
                host_scope, worktree_id, release_state
           FROM worker_terminal_resources`
      )
      .all() as WorkerTerminalRow[]
  }
  const dispatchIds = [...new Set(useRows.map((row) => row.dispatch_id))]
  const terminalHandles = [
    ...new Set(useRows.map((row) => row.terminal_handle).filter((h): h is string => Boolean(h)))
  ]
  const worktreeJson = JSON.stringify(scopedWorktreeIds)
  const dispatchJson = JSON.stringify(dispatchIds)
  const handleBranch =
    terminalHandles.length > 0
      ? `
       UNION
       SELECT t.origin_dispatch_id, t.owner_dispatch_id, t.prior_owner_dispatch_ids, t.created_at,
              t.host_scope, t.worktree_id, t.release_state
         FROM json_each(?) AS target
         CROSS JOIN worker_terminal_resources AS t
           ON t.terminal_handle = target.value`
      : ''
  const sql = `SELECT t.origin_dispatch_id, t.owner_dispatch_id, t.prior_owner_dispatch_ids, t.created_at,
                      t.host_scope, t.worktree_id, t.release_state
                 FROM json_each(?) AS target
                 CROSS JOIN worker_terminal_resources AS t
                   ON t.worktree_id = target.value
               UNION
               SELECT t.origin_dispatch_id, t.owner_dispatch_id, t.prior_owner_dispatch_ids, t.created_at,
                      t.host_scope, t.worktree_id, t.release_state
                 FROM json_each(?) AS target
                 CROSS JOIN worker_terminal_resources AS t
                   ON t.origin_dispatch_id = target.value
               UNION
               SELECT t.origin_dispatch_id, t.owner_dispatch_id, t.prior_owner_dispatch_ids, t.created_at,
                      t.host_scope, t.worktree_id, t.release_state
                 FROM json_each(?) AS target
                 CROSS JOIN worker_terminal_resources AS t
                   ON t.owner_dispatch_id = target.value${handleBranch}`
  const params =
    terminalHandles.length > 0
      ? [worktreeJson, dispatchJson, dispatchJson, JSON.stringify(terminalHandles)]
      : [worktreeJson, dispatchJson, dispatchJson]
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the query selects exactly these columns.
  return db.db.prepare(sql).all(...params) as WorkerTerminalRow[]
}

function readWorkerTerminals(
  db: OrchestrationDbConnection,
  scopedWorktreeIds: readonly string[] | null,
  useRows: readonly WorkerWorktreeUseRow[]
): {
  origins: Set<string>
  startedAtByOrigin: Map<string, number>
  owners: Set<string>
  heldOwners: Set<string>
  handedOff: Set<string>
  releasedWorktreeIds: Set<string>
  heldWorktreeIds: Set<string>
} {
  const rows = readWorkerTerminalRows(db, scopedWorktreeIds, useRows)
  const terminals = {
    origins: new Set<string>(),
    startedAtByOrigin: new Map<string, number>(),
    owners: new Set<string>(),
    heldOwners: new Set<string>(),
    handedOff: new Set<string>(),
    releasedWorktreeIds: new Set<string>(),
    heldWorktreeIds: new Set<string>()
  }
  for (const row of rows) {
    terminals.origins.add(row.origin_dispatch_id)
    const startedAt = dispatchCompletionEpoch(row.created_at)
    // An SSH worker's workspace can share its id with one on this machine; only this machine's workers count.
    const hostScope = readWorkerTerminalHostScope(row.host_scope).kind
    if (startedAt !== null && (hostScope === 'absent' || hostScope === 'local')) {
      terminals.startedAtByOrigin.set(
        row.origin_dispatch_id,
        Math.max(terminals.startedAtByOrigin.get(row.origin_dispatch_id) ?? 0, startedAt)
      )
    }
    terminals.owners.add(row.owner_dispatch_id)
    if (row.release_state !== 'released') {
      terminals.heldOwners.add(row.owner_dispatch_id)
    }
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
  return readCreatedWorktreeEffect(effectsJson, worktreeId) !== null
}

export function readDispatchWorktreeId(
  db: OrchestrationDbConnection,
  dispatchId: string
): string | null {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the query selects exactly this column.
  const row = db.db
    .prepare(
      `SELECT ${WORKER_DISPATCH_WORKTREE_EXPR} AS worktree_id FROM worker_dispatches WHERE dispatch_id = ?`
    )
    .get(dispatchId) as { worktree_id: string | null } | undefined
  return row?.worktree_id ?? null
}

/** Whether another worker was in this worker's worktree at any time since this one started. */
export function anotherWorkerUsedWorktree(
  db: OrchestrationDbConnection,
  dispatchId: string
): boolean {
  const worktreeId = readDispatchWorktreeId(db, dispatchId)
  const uses = worktreeId === null ? [] : readWorkerWorktreeUseRows(db, [worktreeId])
  const own = uses.find((use) => use.dispatch_id === dispatchId)
  return uses.some(
    (use) =>
      use !== own &&
      (!WORKER_SETTLED_STATES.includes(use.state) ||
        // Same second counts: either could have come first.
        epochSecond(use.completed_at ?? use.remote_updated_at) >= epochSecond(own?.created_at))
  )
}

// Starts are stored to the second and some completions to the millisecond.
function epochSecond(value: string | null | undefined): number {
  return Math.floor((dispatchCompletionEpoch(value) ?? Number.NaN) / 1000)
}
