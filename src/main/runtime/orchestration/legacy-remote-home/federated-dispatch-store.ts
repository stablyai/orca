import { OrchestrationStore } from '../db/orchestration-store'
import type { FederatedDispatchRow } from '../db/orchestration-records'
import { OrchestrationError } from '../orchestration-error'
import type { OrchestrationDbConnection } from '../db/orchestration-db'
import type { SqliteRow } from '../../../sqlite/sqlite-statement'
import { FEDERATED_DISPATCH_COLUMN_LIST } from '../db/row-column-lists'

function federatedDispatchRows(rows: SqliteRow[]): FederatedDispatchRow[] {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: both callers select every federated_dispatches column, which is exactly the row shape.
  return rows as FederatedDispatchRow[]
}

/** One statement for a whole worker-list page; the per-id lookup was an N+1 over the page. */
export function listFederatedDispatchesByIds(
  connection: OrchestrationDbConnection,
  dispatchIds: readonly string[]
): FederatedDispatchRow[] {
  if (dispatchIds.length === 0) {
    return []
  }
  return federatedDispatchRows(
    connection.db
      .prepare(
        `SELECT * FROM federated_dispatches
        WHERE dispatch_id IN (SELECT value FROM json_each(?))`
      )
      .all(JSON.stringify([...dispatchIds]))
  )
}

export class FederatedDispatchStore extends OrchestrationStore {
  getFederatedDispatch(dispatchId: string): FederatedDispatchRow | undefined {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the column list names every column of the row type, and a missing one fails compilation.
    return this.db
      .prepare(
        `SELECT ${FEDERATED_DISPATCH_COLUMN_LIST} FROM federated_dispatches WHERE dispatch_id = ?`
      )
      .get(dispatchId) as FederatedDispatchRow | undefined
  }

  listActiveFederatedDispatches(runId?: string): FederatedDispatchRow[] {
    // Each waiting coordinator re-arms every 15 s on main, so read the smaller of the federated rows and the
    // live workers. Both are counted up to a growing cap, so finding the smaller costs a few times its size.
    // The IN list must match the live workers' partial index text for either plan to use it.
    const liveStates = `wd.state IN ('starting', 'ready', 'start_unknown', 'stopping', 'stop_unknown')`
    const countFederated = this.db.prepare(
      'SELECT COUNT(*) AS n FROM (SELECT 1 FROM federated_dispatches LIMIT ?)'
    )
    const countLive = this.db.prepare(
      `SELECT COUNT(*) AS n FROM (SELECT 1 FROM worker_dispatches wd WHERE ${liveStates} LIMIT ?)`
    )
    let federated = 0
    let live = 0
    for (let cap = 64; ; cap *= 4) {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: COUNT(*) returns one integer column.
      federated = (countFederated.get(cap) as { n: number }).n
      if (federated === 0) {
        return []
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: COUNT(*) returns one integer column.
      live = (countLive.get(cap) as { n: number }).n
      if (federated < cap || live < cap) {
        break
      }
    }
    const drive =
      live < federated
        ? `worker_dispatches wd CROSS JOIN federated_dispatches fd ON fd.dispatch_id = wd.dispatch_id`
        : `federated_dispatches fd CROSS JOIN worker_dispatches wd ON wd.dispatch_id = fd.dispatch_id`
    const sql = `SELECT fd.* FROM ${drive}
       CROSS JOIN dispatch_contexts dc ON dc.id = fd.dispatch_id
       WHERE ${liveStates}${runId == null ? '' : ' AND dc.run_id = ?'}
       ORDER BY fd.rowid`
    const statement = this.db.prepare(sql)
    return federatedDispatchRows(runId == null ? statement.all() : statement.all(runId))
  }

  findNextTerminalFederatedDispatchPendingAcknowledgment(
    afterRowId: number
  ): { dispatchId: string; rowId: number } | undefined {
    // CROSS JOIN: this table is usually empty and so has no statistics, and SQLite would scan every worker dispatch.
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the row holds a TEXT primary key and its integer rowid.
    return this.db
      .prepare(
        `SELECT fd.dispatch_id AS dispatchId, fd.rowid AS rowId
       FROM federated_dispatches fd
       CROSS JOIN worker_dispatches wd ON wd.dispatch_id = fd.dispatch_id
       WHERE wd.state NOT IN ('starting', 'ready', 'stopping', 'start_unknown', 'stop_unknown')
         AND fd.to_home_acknowledged_sequence < fd.to_home_imported_sequence
         AND fd.rowid > ?
       ORDER BY fd.rowid
       LIMIT 1`
      )
      .get(afterRowId) as { dispatchId: string; rowId: number } | undefined
  }

  isFederatedDispatchRelayEligible(dispatchId: string): boolean {
    return Boolean(
      this.db
        .prepare(
          `SELECT 1
         FROM federated_dispatches fd
         INNER JOIN worker_dispatches wd ON wd.dispatch_id = fd.dispatch_id
         WHERE fd.dispatch_id = ?
           AND (
             wd.state IN ('starting', 'ready', 'stopping', 'start_unknown', 'stop_unknown')
             OR (
               fd.to_home_acknowledged_sequence < fd.to_home_imported_sequence
             )
           )`
        )
        .get(dispatchId)
    )
  }

  updateFederatedDispatchResources(params: {
    dispatchId: string
    remoteRuntimeEpoch: string
    worktreeId: string
    terminalHandle: string
  }): FederatedDispatchRow {
    this.db
      .prepare(
        `UPDATE federated_dispatches
       SET remote_runtime_epoch = ?, remote_worktree_id = ?, remote_terminal_handle = ?,
           updated_at = datetime('now')
       WHERE dispatch_id = ?`
      )
      .run(params.remoteRuntimeEpoch, params.worktreeId, params.terminalHandle, params.dispatchId)
    const row = this.getFederatedDispatch(params.dispatchId)
    if (!row) {
      throw new OrchestrationError(
        'dispatch_not_found',
        `Federated Dispatch ${params.dispatchId} was not found.`
      )
    }
    return row
  }

  updateFederatedDispatchRuntimeEpoch(dispatchId: string, remoteRuntimeEpoch: string): void {
    this.db
      .prepare(
        `UPDATE federated_dispatches
       SET remote_runtime_epoch = ?, updated_at = datetime('now')
       WHERE dispatch_id = ? AND remote_runtime_epoch IS NOT ?`
      )
      .run(remoteRuntimeEpoch, dispatchId, remoteRuntimeEpoch)
  }

  setFederatedHomeImportSequence(dispatchId: string, sequence: number): void {
    this.db
      .prepare(
        `UPDATE federated_dispatches
       SET to_home_imported_sequence = ?, updated_at = datetime('now')
       WHERE dispatch_id = ? AND to_home_imported_sequence < ?`
      )
      .run(sequence, dispatchId, sequence)
  }

  recordFederatedHomeAcknowledgment(params: {
    dispatchId: string
    remoteRuntimeEpoch: string
    sequence: number
  }): void {
    const federated = this.getFederatedDispatch(params.dispatchId)
    if (
      !federated ||
      !Number.isInteger(params.sequence) ||
      params.sequence < 0 ||
      params.sequence > federated.to_home_imported_sequence
    ) {
      throw new OrchestrationError(
        'request_mismatch',
        `Federation acknowledgment for ${params.dispatchId} exceeds imported relay state.`
      )
    }
    this.db
      .prepare(
        `UPDATE federated_dispatches
       SET remote_runtime_epoch = ?,
           to_home_acknowledged_sequence = CASE
             WHEN remote_runtime_epoch = ?
               THEN MAX(to_home_acknowledged_sequence, ?)
             ELSE ?
           END,
           updated_at = datetime('now')
       WHERE dispatch_id = ?`
      )
      .run(
        params.remoteRuntimeEpoch,
        params.remoteRuntimeEpoch,
        params.sequence,
        params.sequence,
        params.dispatchId
      )
  }

  listFederatedDispatchesByIds(dispatchIds: readonly string[]): FederatedDispatchRow[] {
    return listFederatedDispatchesByIds(this.orchestration, dispatchIds)
  }
}
