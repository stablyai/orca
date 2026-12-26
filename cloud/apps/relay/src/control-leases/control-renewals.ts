import { performance } from 'node:perf_hooks'
import { ASSIGNMENT_LIMITS } from '@orca-cloud/relay-contract/assignment-invariants'
import { RELAY_PROTOCOL_LIMITS } from '@orca-cloud/relay-contract/protocol-limits'
import { validateActivityId } from '../assignment/activity/activity-lease-rows.js'
import { assignmentRow } from '../assignment/assignment-locks.js'
import { integer, text } from '../assignment/assignment-rows.js'
import type { AssignmentStoreContext } from '../assignment/assignment-store-context.js'
import type { AssignmentIdentity } from '../assignment/assignment-types.js'
import {
  CONTROL_RENEWAL_BATCH_SQL,
  CONTROL_RENEWAL_STATEMENT_OUTCOMES,
  controlRenewalBatchParams,
  type ControlRenewalOutcome,
  type ControlRenewalRequest,
  orderedControlRenewalRows,
  readControlRenewalOutcomes
} from './control-renewal-statement.js'
import type { SqlRow } from '../database/database.js'
import { isPostgresPoolConnectFailure } from '../database/postgres-pool-pressure.js'
import { isPostgresReadTimeout } from '../database/relay-database-rejection-fence.js'

export class ControlRenewals {
  constructor(
    private readonly context: AssignmentStoreContext,
    private readonly recordControlRenewal?: (
      durationMs: number,
      outcome: ControlRenewalOutcome
    ) => void
  ) {}

  // Kept as the single-row contract for callers and tests: resolves on a
  // renewal and throws the outcome (or the driver's own error) otherwise.
  async renewControlActivity(
    identity: AssignmentIdentity,
    input: { activityId: string; cellId: string; expiresAt: number }
  ): Promise<void> {
    validateActivityId(input.activityId)
    const now = this.context.now()
    if (!controlRenewalExpiryIsValid(input.expiresAt, now)) {
      throw new Error('invalid_activity_expiry')
    }
    const startedAt = performance.now()
    let outcome: ControlRenewalOutcome = 'database_error'
    try {
      outcome = await renewOneControlActivity(this.context, { identity, ...input }, now)
      if (outcome !== 'renewed') {
        throw new Error(outcome)
      }
    } catch (error) {
      outcome = controlRenewalOutcomeOfError(error)
      throw error
    } finally {
      this.recordControlRenewal?.(performance.now() - startedAt, outcome)
    }
  }

  // Renews every due control lease on a cell in one write transaction, returning
  // one outcome per input row in input order. Never throws for a multi-row batch:
  // a caller routes its own session on its own outcome.
  async renewControlActivities(
    rows: readonly ControlRenewalRequest[]
  ): Promise<ControlRenewalOutcome[]> {
    const now = this.context.now()
    const outcomes = Array.from<ControlRenewalOutcome>({ length: rows.length })
    const accepted: (ControlRenewalRequest & { index: number })[] = []
    for (const [index, row] of rows.entries()) {
      const rejection = controlRenewalRejection(row, now)
      if (rejection) {
        outcomes[index] = rejection
      } else {
        accepted.push({ ...row, index })
      }
    }
    const startedAt = performance.now()
    try {
      if (accepted.length === 0) {
        return outcomes
      }
      let results: ControlRenewalOutcome[]
      try {
        results = await executeControlRenewals(this.context, accepted, now)
      } catch (error) {
        if (rows.length === 1) {
          outcomes[accepted[0]!.index] = controlRenewalOutcomeOfError(error)
          throw error
        }
        results = accepted.map(() => 'database_error')
      }
      for (const [position, row] of accepted.entries()) {
        outcomes[row.index] = results[position]!
      }
      return outcomes
    } finally {
      // Every path, so a rethrown lone renewal and an all-invalid batch are
      // counted the same as a batch that reached PostgreSQL.
      const durationMs = performance.now() - startedAt
      for (const outcome of outcomes) {
        this.recordControlRenewal?.(durationMs, outcome)
      }
    }
  }
}

async function executeControlRenewals(
  context: AssignmentStoreContext,
  rows: readonly ControlRenewalRequest[],
  now: number
): Promise<ControlRenewalOutcome[]> {
  if (rows.length === 1) {
    return [await renewOneControlActivity(context, rows[0]!, now, 'priority')]
  }
  if (context.database.dialect !== 'postgres') {
    // Correctness over throughput: the SQLite writer is serialized anyway, and
    // this is the dialect the unit suites run on.
    return await renewControlActivitiesInSeries(context, rows, now)
  }
  const ordered = orderedControlRenewalRows(rows.map((row, index) => ({ ...row, index })))
  const outcomes = Array.from<ControlRenewalOutcome>({ length: rows.length })
  try {
    const parsed = readControlRenewalOutcomes(
      await priorityQuery(
        context,
        CONTROL_RENEWAL_BATCH_SQL,
        controlRenewalBatchParams(ordered, now)
      ),
      ordered.length
    )
    for (const [position, row] of ordered.entries()) {
      outcomes[row.index] = parsed[position]!
    }
    return outcomes
  } catch (error) {
    // One contended host can fail the batch; fall back to per-host writes so other leases still renew.
    console.warn(
      JSON.stringify({
        event: 'orca_relay_control_renewal_batch_failed',
        rows: ordered.length,
        message: String((error as { message?: unknown }).message)
      })
    )
    // Skip fallback on connection loss/read timeout; per-host retries multiply load on the same stalled pool/server.
    if (isPostgresPoolConnectFailure(error) || isPostgresReadTimeout(error)) {
      return outcomes.fill('database_error')
    }
    await Promise.all(
      ordered.map(async (row) => {
        try {
          outcomes[row.index] = await renewOneControlActivity(context, row, now)
        } catch {
          outcomes[row.index] = 'database_error'
        }
      })
    )
    return outcomes
  }
}

async function priorityQuery(
  context: AssignmentStoreContext,
  sql: string,
  params: unknown[]
): Promise<SqlRow[]> {
  return context.database.queryPriority
    ? await context.database.queryPriority(sql, params)
    : await context.database.query(sql, params)
}

async function renewControlActivitiesInSeries(
  context: AssignmentStoreContext,
  rows: readonly ControlRenewalRequest[],
  now: number
): Promise<ControlRenewalOutcome[]> {
  const outcomes: ControlRenewalOutcome[] = []
  for (const row of rows) {
    try {
      outcomes.push(await renewOneControlActivity(context, row, now))
    } catch {
      outcomes.push('database_error')
    }
  }
  return outcomes
}

// Returns the outcome; a driver or pool failure reaches the caller unchanged.
async function renewOneControlActivity(
  context: AssignmentStoreContext,
  row: ControlRenewalRequest,
  now: number,
  lane: 'general' | 'priority' = 'general'
): Promise<ControlRenewalOutcome> {
  if (context.database.dialect === 'postgres') {
    const params = controlRenewalBatchParams([row], now)
    return readControlRenewalOutcomes(
      lane === 'priority'
        ? await priorityQuery(context, CONTROL_RENEWAL_BATCH_SQL, params)
        : await context.database.query(CONTROL_RENEWAL_BATCH_SQL, params),
      1
    )[0]!
  }
  try {
    return await renewTransactionalControlActivity(context, row.identity, row, now)
  } catch (error) {
    const message = String((error as { message?: unknown }).message)
    if (!CONTROL_RENEWAL_STATEMENT_OUTCOMES.has(message as ControlRenewalOutcome)) {
      throw error
    }
    return message as ControlRenewalOutcome
  }
}

async function renewTransactionalControlActivity(
  context: AssignmentStoreContext,
  identity: AssignmentIdentity,
  input: { activityId: string; cellId: string; expiresAt: number },
  now: number
): Promise<ControlRenewalOutcome> {
  // Bypass the process queue so a network-stalled activity call cannot suppress renewal.
  await context.database.transaction(async (transaction) => {
    const assignment = await assignmentRow(transaction, identity)
    if (!assignment) {
      throw new Error('assignment_not_found')
    }
    const assignmentCellId = text(assignment, 'cell_id')
    if (input.cellId !== assignmentCellId) {
      const migration = (
        await transaction.queryLocked(
          `SELECT assignment_epoch FROM relay_assignment_migrations
             WHERE user_id = ? AND relay_host_id = ?
               AND source_cell_id = ? AND target_cell_id = ?
               AND assignment_epoch = ?
               AND completed_at IS NULL AND aborted_at IS NULL`,
          [
            identity.userId,
            identity.relayHostId,
            input.cellId,
            assignmentCellId,
            integer(assignment, 'assignment_epoch')
          ]
        )
      )[0]
      if (!migration) {
        throw new Error('activity_cell_not_authoritative')
      }
    }
    const lease = (
      await transaction.queryLocked(
        `SELECT * FROM relay_assignment_activity_leases
           WHERE user_id = ? AND relay_host_id = ? AND activity_id = ?`,
        [identity.userId, identity.relayHostId, input.activityId]
      )
    )[0]
    if (!lease) {
      throw new Error('control_activity_not_found')
    }
    if (text(lease, 'activity_kind') !== 'control' || text(lease, 'cell_id') !== input.cellId) {
      throw new Error('control_activity_moved')
    }
    await transaction.query(
      `UPDATE relay_assignment_activity_leases SET
           expires_at = CASE WHEN expires_at > ? THEN expires_at ELSE ? END,
           updated_at = CASE WHEN updated_at > ? THEN updated_at ELSE ? END
         WHERE user_id = ? AND relay_host_id = ? AND activity_id = ?`,
      [
        input.expiresAt,
        input.expiresAt,
        now,
        now,
        identity.userId,
        identity.relayHostId,
        input.activityId
      ]
    )
    await transaction.query(
      `UPDATE relay_assignments SET
           lease_expires_at = CASE WHEN lease_expires_at > ? THEN lease_expires_at ELSE ? END,
           last_activity_at = CASE WHEN last_activity_at > ? THEN last_activity_at ELSE ? END
         WHERE user_id = ? AND relay_host_id = ?`,
      [input.expiresAt, input.expiresAt, now, now, identity.userId, identity.relayHostId]
    )
  })
  return 'renewed'
}

function controlRenewalExpiryIsValid(expiresAt: number, now: number): boolean {
  const maximumExpiresAt =
    now + ASSIGNMENT_LIMITS.activityLeaseMs + RELAY_PROTOCOL_LIMITS.controlPingIntervalMs * 2
  return Number.isSafeInteger(expiresAt) && expiresAt > now && expiresAt <= maximumExpiresAt
}

// A renewal that threw still owes the metric an outcome: the message carries one
// when the statement decided it, and anything else is the driver failing.
function controlRenewalOutcomeOfError(error: unknown): ControlRenewalOutcome {
  const message = String((error as { message?: unknown }).message)
  return CONTROL_RENEWAL_STATEMENT_OUTCOMES.has(message as ControlRenewalOutcome)
    ? (message as ControlRenewalOutcome)
    : 'database_error'
}

function controlRenewalRejection(
  row: ControlRenewalRequest,
  now: number
): ControlRenewalOutcome | null {
  try {
    validateActivityId(row.activityId)
  } catch {
    return 'invalid_activity_id'
  }
  return controlRenewalExpiryIsValid(row.expiresAt, now) ? null : 'invalid_activity_expiry'
}
