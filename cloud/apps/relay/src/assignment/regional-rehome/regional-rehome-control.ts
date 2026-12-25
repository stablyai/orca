import { integer } from '../assignment-rows.js'
import type { AssignmentStoreContext } from '../assignment-store-context.js'
import type { RegionalRehomeFleetSafety } from './regional-rehome-fleet-safety.js'
import type { RelayDatabase, SqlRow } from '../../database/database.js'
import {
  REGIONAL_REHOME_DEFAULT_HOST_COOLDOWN_MS
} from '../../database/schema/assignment-tables.js'

export type RegionalRehomeControl = {
  generation: number
  enabled: boolean
  observationStartedAt: number
  notBefore: number
  ratePerMinute: number
  preferenceMaxAgeMs: number
  hostCooldownMs: number
  drainGraceMs: number
}

// Consecutive drain-dispatch failures that latch the durable control off. Any
// drain receipt and any enable reset it, so it reads "dispatch is broken now".
const REGIONAL_REHOME_FAILURE_BUDGET = 3
const REGIONAL_REHOME_OBSERVATION_MS = 24 * 60 * 60_000

// The operator's regional rehome switch, for rehome on reconnect; null without the row.
export async function regionRehomeSwitch(
  context: AssignmentStoreContext
): Promise<{ enabled: boolean; notBefore: number } | null> {
  const control = (
    await context.database.query(
      `SELECT enabled, not_before FROM relay_region_rehome_control WHERE control_id = 'global'`
    )
  )[0]
  return control
    ? { enabled: Number(control.enabled) === 1, notBefore: Number(control.not_before) }
    : null
}

export async function inspectRegionalRehomeControl(
  context: AssignmentStoreContext
): Promise<RegionalRehomeControl> {
  const now = context.now()
  return await context.database.transaction(async (transaction) => {
    await initializeRegionalRehomeControl(transaction, now)
    const row = (
      await transaction.query(
        `SELECT * FROM relay_region_rehome_control WHERE control_id = 'global'`
      )
    )[0]!
    return regionalRehomeControl(row)
  })
}

export async function applyRegionalRehomeControl(
  context: AssignmentStoreContext,
  input: {
    expectedGeneration: number
    enabled: boolean
    notBefore: number
    ratePerMinute: number
    preferenceMaxAgeMs: number
    hostCooldownMs: number
    drainGraceMs: number
  }
): Promise<RegionalRehomeControl> {
  if (!Number.isSafeInteger(input.expectedGeneration) || input.expectedGeneration < 0) {
    throw new Error('invalid_regional_rehome_generation')
  }
  if (!Number.isSafeInteger(input.notBefore) || input.notBefore < 0) {
    throw new Error('invalid_regional_rehome_not_before')
  }
  if (
    !Number.isSafeInteger(input.ratePerMinute) ||
    input.ratePerMinute < 1 ||
    input.ratePerMinute > 120
  ) {
    throw new Error('invalid_regional_rehome_rate')
  }
  if (
    !Number.isSafeInteger(input.preferenceMaxAgeMs) ||
    input.preferenceMaxAgeMs < 60_000 ||
    input.preferenceMaxAgeMs > 30 * 24 * 60 * 60_000
  ) {
    throw new Error('invalid_regional_rehome_preference_age')
  }
  if (
    !Number.isSafeInteger(input.hostCooldownMs) ||
    input.hostCooldownMs < 60_000 ||
    input.hostCooldownMs > 30 * 24 * 60 * 60_000
  ) {
    throw new Error('invalid_regional_rehome_host_cooldown')
  }
  if (
    !Number.isSafeInteger(input.drainGraceMs) ||
    input.drainGraceMs < 60_000 ||
    input.drainGraceMs > 60 * 60_000
  ) {
    throw new Error('invalid_regional_rehome_drain_grace')
  }
  const now = context.now()
  return await context.database.transaction(async (transaction) => {
    await initializeRegionalRehomeControl(transaction, now)
    const current = (
      await transaction.queryLocked(
        `SELECT * FROM relay_region_rehome_control WHERE control_id = 'global'`
      )
    )[0]!
    if (integer(current, 'generation') !== input.expectedGeneration) {
      throw new Error('regional_rehome_generation_mismatch')
    }
    if (
      input.enabled &&
      input.notBefore < integer(current, 'observation_started_at') + REGIONAL_REHOME_OBSERVATION_MS
    ) {
      throw new Error('regional_rehome_observation_window_incomplete')
    }
    await transaction.query(
      `UPDATE relay_region_rehome_control
         SET generation = generation + 1, enabled = ?, not_before = ?,
             rate_per_minute = ?, preference_max_age_ms = ?, host_cooldown_ms = ?,
             drain_grace_ms = ?, updated_at = ?
         WHERE control_id = 'global'`,
      [
        input.enabled ? 1 : 0,
        input.notBefore,
        input.ratePerMinute,
        input.preferenceMaxAgeMs,
        input.hostCooldownMs,
        input.drainGraceMs,
        now
      ]
    )
    if (input.enabled) {
      // A budget spent under a previous enable is not evidence about this one.
      // Without this an old counter latches the fresh enable straight back off
      // on its first transient failure.
      await transaction.query(
        `INSERT INTO relay_region_rehome_worker_state
           (worker_id, next_dispatch_at, paused_until, consecutive_failures, updated_at)
           VALUES ('global', 0, 0, 0, ?)
           ON CONFLICT (worker_id) DO UPDATE
             SET paused_until = 0, consecutive_failures = 0,
                 updated_at = excluded.updated_at`,
        [now]
      )
    }
    const updated = (
      await transaction.query(
        `SELECT * FROM relay_region_rehome_control WHERE control_id = 'global'`
      )
    )[0]!
    return regionalRehomeControl(updated)
  })
}

export async function disableRegionalRehomeControl(
  context: AssignmentStoreContext
): Promise<boolean> {
  const now = context.now()
  const result = await context.database.query(
    `UPDATE relay_region_rehome_control
       SET generation = generation + 1, enabled = 0, updated_at = ?
       WHERE control_id = 'global' AND enabled = 1`,
    [now]
  )
  return integer(result[0]!, 'changes') === 1
}

async function initializeRegionalRehomeControl(
  database: RelayDatabase,
  now: number
): Promise<void> {
  await database.query(
    `INSERT INTO relay_region_rehome_control
       (control_id, generation, enabled, observation_started_at, not_before,
        rate_per_minute, preference_max_age_ms, host_cooldown_ms, drain_grace_ms,
        updated_at)
       VALUES ('global', 0, 0, ?, 0, 10, ?, ?, ?, ?)
       ON CONFLICT (control_id) DO NOTHING`,
    [now, 24 * 60 * 60_000, REGIONAL_REHOME_DEFAULT_HOST_COOLDOWN_MS, 60 * 60_000, now]
  )
}

export async function pauseRegionalRehomeForSafety(
  transaction: RelayDatabase,
  worker: SqlRow,
  now: number,
  reason: string,
  fleetSafety: RegionalRehomeFleetSafety
): Promise<Record<string, string | number> | null> {
  const event = await disableRegionalRehomeForSafety(transaction, now, reason, fleetSafety)
  await incrementRegionalRehomeWorkerFailure(transaction, worker, now)
  return event
}

export async function disableRegionalRehomeForSafety(
  database: RelayDatabase,
  now: number,
  reason: string,
  fleetSafety: RegionalRehomeFleetSafety
): Promise<Record<string, string | number> | null> {
  const disabled = await database.query(
    `UPDATE relay_region_rehome_control
       SET generation = generation + 1, enabled = 0, updated_at = ?
       WHERE control_id = 'global' AND enabled = 1
       RETURNING generation`,
    [now]
  )
  // Return disable reason for logging after commit; inspection alone shows only enabled=false, and rolled-back decisions must not log.
  if (disabled.length === 0) {
    return null
  }
  return {
    event: 'orca_relay_regional_rehome_safety_disabled',
    reason,
    controlGeneration: integer(disabled[0]!, 'generation'),
    now,
    requiredCells: fleetSafety.requiredCells,
    missingCells: fleetSafety.missingCells,
    observedAt: fleetSafety.observedAt,
    sqlFailures: fleetSafety.sqlFailures,
    reconnects: fleetSafety.reconnects,
    maxReconnects: fleetSafety.maxReconnects,
    controlActivityRecoveryFailures: fleetSafety.controlActivityRecoveryFailures,
    databasePoolWaiting: fleetSafety.databasePoolWaiting,
    databasePoolWaitersMax: fleetSafety.databasePoolWaitersMax,
    databasePoolWaitMsMax: fleetSafety.databasePoolWaitMsMax
  }
}

export async function markRegionalRehomeDispatchClaimed(
  transaction: RelayDatabase,
  attemptId: string,
  now: number,
  intervalMs: number
): Promise<void> {
  await transaction.query(
    `UPDATE relay_region_rehome_attempts
       SET send_attempts = send_attempts + 1, last_send_attempt_at = ?, updated_at = ?
       WHERE attempt_id = ?`,
    [now, now, attemptId]
  )
  await transaction.query(
    `UPDATE relay_region_rehome_worker_state
       SET next_dispatch_at = ?, updated_at = ? WHERE worker_id = 'global'`,
    [now + intervalMs, now]
  )
}

// Returns the durable disable this failure caused, for the caller to log once
// its transaction commits; null when the budget survives or was already spent.
async function incrementRegionalRehomeWorkerFailure(
  transaction: RelayDatabase,
  worker: SqlRow,
  now: number
): Promise<Record<string, string | number> | null> {
  const failures = integer(worker, 'consecutive_failures') + 1
  const spent = failures >= REGIONAL_REHOME_FAILURE_BUDGET
  await transaction.query(
    `UPDATE relay_region_rehome_worker_state
       SET consecutive_failures = ?, paused_until = ?, updated_at = ?
       WHERE worker_id = 'global'`,
    [failures, spent ? now + 5 * 60_000 : 0, now]
  )
  if (!spent) {
    return null
  }
  const disabled = await transaction.query(
    `UPDATE relay_region_rehome_control
       SET generation = generation + 1, enabled = 0, updated_at = ?
       WHERE control_id = 'global' AND enabled = 1
       RETURNING generation`,
    [now]
  )
  // The disable is otherwise invisible: inspection only shows enabled=false and
  // nothing records that the failure budget, not an operator, turned it off.
  if (disabled.length === 0) {
    return null
  }
  return {
    event: 'orca_relay_regional_rehome_failure_budget_disabled',
    controlGeneration: integer(disabled[0]!, 'generation'),
    consecutiveFailures: failures,
    now
  }
}

function regionalRehomeControl(row: SqlRow): RegionalRehomeControl {
  return {
    generation: integer(row, 'generation'),
    enabled: integer(row, 'enabled') === 1,
    observationStartedAt: integer(row, 'observation_started_at'),
    notBefore: integer(row, 'not_before'),
    ratePerMinute: integer(row, 'rate_per_minute'),
    preferenceMaxAgeMs: integer(row, 'preference_max_age_ms'),
    hostCooldownMs: integer(row, 'host_cooldown_ms'),
    drainGraceMs: integer(row, 'drain_grace_ms')
  }
}
