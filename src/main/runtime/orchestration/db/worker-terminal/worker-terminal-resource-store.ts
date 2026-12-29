import { OrchestrationStore } from '../orchestration-store'
import type {
  WorkerTerminalResourceRow,
  WorkerTerminalOwnershipState
} from '../../terminal-authority/release/worker-terminal-ownership'
import {
  KEPT_OPEN_WORKER_TERMINAL_SQL,
  WORKER_SETTLED_STATES
} from '../../terminal-authority/release/worker-terminal-ownership'
import { OrchestrationError } from '../../orchestration-error'
import { generateId } from '../generated-id'
import { WORKER_TERMINAL_RESOURCE_COLUMN_LIST } from '../row-column-lists'
import { formerlyOwnedResourceIdSql } from './worker-terminal-prior-owner-index'
import { workerTerminalProcessBootId } from '../../terminal-authority/release/worker-terminal-boot-exit-proof'
import { CURRENT_WORKER_TERMINAL_RESOURCE_ORDER_SQL } from './worker-terminal-resource-selection'

export class WorkerTerminalStore extends OrchestrationStore {
  // Pre-v23 input and reuse cannot be proven; historical terminals remain external.

  // Historical renderer input and reuse cannot be proven, so pre-v23 terminals stay external.
  backfillWorkerTerminalResources(): void {
    const rows = this.db
      .prepare(
        `SELECT w.dispatch_id, w.worktree_id, w.agent_terminal_handle,
              d.assignee_pane_key, d.process_incarnation
         FROM worker_dispatches w
         JOIN dispatch_contexts d ON d.id = w.dispatch_id
        WHERE w.agent_terminal_handle IS NOT NULL
          AND NOT EXISTS (SELECT 1 FROM federated_dispatches f WHERE f.dispatch_id = w.dispatch_id)
          AND NOT EXISTS (
            SELECT 1 FROM worker_terminal_resources r WHERE r.owner_dispatch_id = w.dispatch_id
          )`
      )
      .all() as {
      dispatch_id: string
      worktree_id: string | null
      agent_terminal_handle: string
      assignee_pane_key: string | null
      process_incarnation: string | null
    }[]
    const insert = this.db.prepare(
      `INSERT INTO worker_terminal_resources (
       id, origin_dispatch_id, owner_dispatch_id, worktree_id, terminal_handle,
       pane_key, process_incarnation, ownership_state, release_state, retained_reason
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    for (const row of rows) {
      insert.run(
        generateId('wtr'),
        row.dispatch_id,
        row.dispatch_id,
        row.worktree_id,
        row.agent_terminal_handle,
        row.assignee_pane_key,
        row.process_incarnation,
        'external',
        'retained',
        'legacy_ambiguous'
      )
    }
  }

  // No transaction: composes inside worker-start's authority transaction.
  createWorkerTerminalResourceStatement(params: {
    dispatchId: string
    worktreeId: string | null
    worktreeInstanceId?: string | null
    terminalHandle: string
    paneKey: string | null
    processIncarnation: string | null
    endpointId?: string | null
    endpointIncarnation?: string | null
    hostScope?: string | null
    ownership: Extract<WorkerTerminalOwnershipState, 'owned' | 'external'>
  }): WorkerTerminalResourceRow {
    return this.notifyCrewAfter('createWorkerTerminalResourceStatement', params, () => {
      const id = generateId('wtr')
      this.db
        .prepare(
          `INSERT INTO worker_terminal_resources (
         id, origin_dispatch_id, owner_dispatch_id, worktree_id, worktree_instance_id, terminal_handle,
         pane_key, process_incarnation, process_boot_id, endpoint_id, endpoint_incarnation, host_scope,
         ownership_state, release_state, retained_reason
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'not_requested', ?)`
        )
        .run(
          id,
          params.dispatchId,
          params.dispatchId,
          params.worktreeId,
          params.worktreeInstanceId ?? null,
          params.terminalHandle,
          params.paneKey,
          params.processIncarnation,
          workerTerminalProcessBootId(params.hostScope, params.processIncarnation),
          params.endpointId ?? null,
          params.endpointIncarnation ?? params.processIncarnation,
          params.hostScope ?? null,
          params.ownership,
          params.ownership === 'external' ? 'external_terminal' : null
        )
      return this.getWorkerTerminalResource(id) as WorkerTerminalResourceRow
    })
  }

  getWorkerTerminalResource(id: string): WorkerTerminalResourceRow | undefined {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the column list names every column of the row type, and a missing one fails compilation.
    return this.db
      .prepare(
        `SELECT ${WORKER_TERMINAL_RESOURCE_COLUMN_LIST} FROM worker_terminal_resources WHERE id = ?`
      )
      .get(id) as WorkerTerminalResourceRow | undefined
  }

  getWorkerTerminalResourceByOwner(dispatchId: string): WorkerTerminalResourceRow | undefined {
    // Explicit projection so SyncDatabase caches this per-lineage-step statement; `SELECT *` never is.
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the column list names every column of the row type, and a missing one fails compilation.
    return this.db
      .prepare(
        `SELECT ${WORKER_TERMINAL_RESOURCE_COLUMN_LIST} FROM worker_terminal_resources WHERE owner_dispatch_id = ?`
      )
      .get(dispatchId) as WorkerTerminalResourceRow | undefined
  }

  getWorkerTerminalResourceByHandle(terminalHandle: string): WorkerTerminalResourceRow | undefined {
    // Explicit projection so SyncDatabase keeps this hot lookup statement compiled; `SELECT *` is never cached.
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the column list names every column of the row type, and a missing one fails compilation.
    return this.db
      .prepare(
        `SELECT ${WORKER_TERMINAL_RESOURCE_COLUMN_LIST} FROM worker_terminal_resources
        WHERE terminal_handle = ? ${CURRENT_WORKER_TERMINAL_RESOURCE_ORDER_SQL}`
      )
      .get(terminalHandle) as WorkerTerminalResourceRow | undefined
  }

  getWorkerTerminalResourceByProcessIncarnation(
    processIncarnation: string
  ): WorkerTerminalResourceRow | undefined {
    // An explicit projection, so SyncDatabase keeps this hot statement compiled; `SELECT *` is never cached.
    const row = this.db
      .prepare(
        `SELECT ${WORKER_TERMINAL_RESOURCE_COLUMN_LIST} FROM worker_terminal_resources
        WHERE process_incarnation = +? ${CURRENT_WORKER_TERMINAL_RESOURCE_ORDER_SQL}`
      )
      .get(processIncarnation)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the column list is checked against WorkerTerminalResourceRow, and projected-row-getters.test.ts verifies the returned row.
    return row as WorkerTerminalResourceRow | undefined
  }

  getWorkerTerminalResourceFormerlyOwnedBy(
    dispatchId: string
  ): WorkerTerminalResourceRow | undefined {
    const row = this.db
      .prepare(
        `SELECT ${WORKER_TERMINAL_RESOURCE_COLUMN_LIST} FROM worker_terminal_resources
        WHERE id = ${formerlyOwnedResourceIdSql('?')}`
      )
      .get(dispatchId)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the column list names every column of the row type, and a missing one fails compilation.
    return row as WorkerTerminalResourceRow | undefined
  }

  /**
   * Records bounded recovery bookkeeping without changing ownership or release intent. `owner`, when given,
   * charges the attempt only to that dispatch's custody: a row transferred meanwhile is left alone.
   */
  recordWorkerTerminalRecoveryAttempt(
    resourceId: string,
    owner?: string
  ): WorkerTerminalResourceRow | undefined {
    this.db
      .prepare(
        `UPDATE worker_terminal_resources
          SET recovery_attempt_count = MIN(recovery_attempt_count + 1, 32),
              last_recovery_at = datetime('now'), updated_at = datetime('now')
        WHERE id = ? AND (? IS NULL OR owner_dispatch_id = ?)`
      )
      .run(resourceId, owner ?? null, owner ?? null)
    return this.getWorkerTerminalResource(resourceId)
  }

  // Transfer an exact settled resource and fence the prior owner; caller owns the transaction.
  transferWorkerTerminalResourceStatement(params: {
    resourceId: string
    toDispatchId: string
    terminalHandle: string
    paneKey: string
    processIncarnation: string
    endpointId?: string | null
    endpointIncarnation?: string | null
    hostScope: string | null
  }): WorkerTerminalResourceRow {
    return this.notifyCrewAfter('transferWorkerTerminalResourceStatement', params, () => {
      const resource = this.getWorkerTerminalResource(params.resourceId)
      if (!resource) {
        throw new OrchestrationError(
          'dispatch_not_found',
          `Worker terminal resource ${params.resourceId} was not found.`
        )
      }
      const priorOwners = JSON.parse(resource.prior_owner_dispatch_ids) as string[]
      priorOwners.push(resource.owner_dispatch_id)
      // Keep open, from the user or the coordinator, belongs to the worker until it is released.
      this.db
        .prepare(
          `UPDATE worker_terminal_resources
       SET owner_dispatch_id = ?, prior_owner_dispatch_ids = ?,
           release_state = CASE WHEN ${KEPT_OPEN_WORKER_TERMINAL_SQL}
             THEN release_state ELSE 'not_requested' END,
           retained_reason = CASE WHEN ${KEPT_OPEN_WORKER_TERMINAL_SQL}
             THEN retained_reason END,
           release_requested_at = NULL, release_completed_at = NULL,
           release_error = NULL, auto_release_at = NULL, auto_release_dispatch_id = NULL,
           terminal_handle = ?, pane_key = ?, process_incarnation = ?, process_boot_id = ?,
           endpoint_id = COALESCE(?, endpoint_id), endpoint_incarnation = ?,
           host_scope = ?, updated_at = datetime('now')
       WHERE id = ? AND ownership_state = 'owned'`
        )
        .run(
          params.toDispatchId,
          JSON.stringify(priorOwners),
          params.terminalHandle,
          params.paneKey,
          params.processIncarnation,
          workerTerminalProcessBootId(params.hostScope, params.processIncarnation),
          params.endpointId ?? null,
          params.endpointIncarnation ?? params.processIncarnation,
          params.hostScope,
          params.resourceId
        )
      return this.getWorkerTerminalResource(params.resourceId) as WorkerTerminalResourceRow
    })
  }

  // A new process in the same pane is ordinary user work, not the settled Dispatch's resource.
  retainReplacedWorkerTerminalResources(params: {
    paneKey: string
    worktreeId: string
    hostScope: string
    processIncarnation: string
  }): number {
    return Number(
      this.db
        .prepare(
          `UPDATE worker_terminal_resources
          SET release_state = 'retained', retained_reason = 'identity_unproven',
              updated_at = datetime('now')
        WHERE pane_key = ? AND worktree_id = ? AND host_scope = ?
          AND process_incarnation IS NOT NULL AND process_incarnation != ?
          AND ownership_state = 'owned' AND release_state = 'not_requested'
          AND EXISTS (
            SELECT 1 FROM worker_dispatches w
             WHERE w.dispatch_id = worker_terminal_resources.owner_dispatch_id
               AND w.state IN (${WORKER_SETTLED_STATES.map(() => '?').join(', ')})
          )`
        )
        .run(
          params.paneKey,
          params.worktreeId,
          params.hostScope,
          params.processIncarnation,
          ...WORKER_SETTLED_STATES
        ).changes
    )
  }

  /** A detached pane keeps its process, so the resources it owns follow its new pane key. */
  rekeyWorkerTerminalResourcePaneKey(params: { fromPaneKey: string; toPaneKey: string }): number {
    return this.notifyCrewAfter('rekeyWorkerTerminalResourcePaneKey', params, () =>
      this.refilePaneResources(params.fromPaneKey, params.toPaneKey, null)
    )
  }

  /** The pane moved to another workspace; where the worker was created stays on its dispatch. */
  refileWorkerTerminalResources(params: {
    paneKey: string
    worktreeId: string
    worktreeInstanceId?: string | null
  }): number {
    return this.notifyCrewAfter('refileWorkerTerminalResources', params, () =>
      this.refilePaneResources(
        params.paneKey,
        params.paneKey,
        params.worktreeId,
        params.worktreeInstanceId
      )
    )
  }

  private refilePaneResources(
    fromPaneKey: string,
    toPaneKey: string,
    worktreeId: string | null,
    worktreeInstanceId?: string | null
  ): number {
    // Only workspace moves touch worktree_instance_id; pane-only rekeys preserve it.
    const updateInstance = worktreeId !== null && worktreeInstanceId !== undefined
    return Number(
      this.db
        .prepare(
          `UPDATE worker_terminal_resources
          SET pane_key = ?,
              worktree_id = COALESCE(?, worktree_id),
              worktree_instance_id = CASE WHEN ? THEN ? ELSE worktree_instance_id END,
              updated_at = datetime('now')
        WHERE pane_key = ? AND release_state != 'released'`
        )
        .run(
          toPaneKey,
          worktreeId,
          updateInstance ? 1 : 0,
          updateInstance ? worktreeInstanceId : null,
          fromPaneKey
        ).changes
    )
  }
}
