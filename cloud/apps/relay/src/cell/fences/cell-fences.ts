import { integer, text } from '../../assignment/assignment-rows.js'
import type { AssignmentStoreContext } from '../../assignment/assignment-store-context.js'
import type { AssignmentIdentity } from '../../assignment/assignment-types.js'
import type { RelayDatabase, SqlRow } from '../../database/database.js'

export const CELL_FENCE_TTL_MS = 5 * 60 * 1_000

export async function attestCellFence(
  context: AssignmentStoreContext,
  cellId: string,
  cellIncarnation: string
): Promise<number> {
  const now = context.now()
  return await context.database.transaction(async (transaction) => {
    const cell = (
      await transaction.queryLocked(`SELECT * FROM relay_cells WHERE cell_id = ?`, [cellId])
    )[0]
    if (!cell) {
      throw new Error('cell_not_found')
    }
    if (integer(cell, 'enabled') !== 0) {
      throw new Error('cell_fence_admission_enabled')
    }
    const runtime = (
      await transaction.queryLocked(`SELECT * FROM relay_cell_runtime WHERE cell_id = ?`, [cellId])
    )[0]
    if (
      !runtime ||
      text(runtime, 'cell_incarnation') !== cellIncarnation ||
      integer(runtime, 'last_heartbeat_at') > now - context.heartbeatTtlMs
    ) {
      throw new Error('cell_fence_runtime_not_stale')
    }
    const expiresAt = now + CELL_FENCE_TTL_MS
    await transaction.query(
      `INSERT INTO relay_cell_fences
         (cell_id, cell_incarnation, attested_at, expires_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT (cell_id) DO UPDATE SET
           cell_incarnation = excluded.cell_incarnation,
           attested_at = excluded.attested_at,
           expires_at = excluded.expires_at`,
      [cellId, cellIncarnation, now, expiresAt]
    )
    return expiresAt
  })
}

export async function adoptLegacyCellFence(
  context: AssignmentStoreContext,
  cellId: string,
  cellIncarnation: string
): Promise<number> {
  const now = context.now()
  return await context.database.transaction(async (transaction) => {
    const cell = (
      await transaction.queryLocked(`SELECT * FROM relay_cells WHERE cell_id = ?`, [cellId])
    )[0]
    if (!cell) {
      throw new Error('cell_not_found')
    }
    if (integer(cell, 'enabled') !== 0) {
      throw new Error('cell_fence_admission_enabled')
    }
    const runtime = (
      await transaction.queryLocked(`SELECT * FROM relay_cell_runtime WHERE cell_id = ?`, [cellId])
    )[0]
    if (
      !runtime ||
      text(runtime, 'cell_incarnation') !== cellIncarnation ||
      integer(runtime, 'last_heartbeat_at') > now - context.heartbeatTtlMs
    ) {
      throw new Error('cell_fence_runtime_not_stale')
    }
    const attempt = (
      await transaction.queryLocked(
        `SELECT attempt_id FROM relay_cell_fence_attempts
           WHERE cell_id = ? ORDER BY created_at DESC LIMIT 1`,
        [cellId]
      )
    )[0]
    if (attempt) {
      throw new Error('legacy_cell_fence_attempt_exists')
    }
    const expiresAt = now + CELL_FENCE_TTL_MS
    await transaction.query(
      `INSERT INTO relay_cell_fences
         (cell_id, cell_incarnation, attested_at, expires_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT (cell_id) DO UPDATE SET
           cell_incarnation = excluded.cell_incarnation,
           attested_at = excluded.attested_at,
           expires_at = excluded.expires_at`,
      [cellId, cellIncarnation, now, expiresAt]
    )
    return expiresAt
  })
}

export async function commitLegacyCellFenceAdoption(
  context: AssignmentStoreContext,
  cellId: string,
  cellIncarnation: string
): Promise<void> {
  const now = context.now()
  await context.database.transaction(async (transaction) => {
    const cell = (
      await transaction.queryLocked(`SELECT * FROM relay_cells WHERE cell_id = ?`, [cellId])
    )[0]
    if (!cell) {
      throw new Error('cell_not_found')
    }
    if (integer(cell, 'enabled') !== 0) {
      throw new Error('cell_fence_admission_enabled')
    }
    const runtime = (
      await transaction.queryLocked(`SELECT * FROM relay_cell_runtime WHERE cell_id = ?`, [cellId])
    )[0]
    const fence = (
      await transaction.queryLocked(`SELECT * FROM relay_cell_fences WHERE cell_id = ?`, [cellId])
    )[0]
    const attempt = (
      await transaction.queryLocked(
        `SELECT attempt_id FROM relay_cell_fence_attempts
           WHERE cell_id = ? ORDER BY created_at DESC LIMIT 1`,
        [cellId]
      )
    )[0]
    if (attempt) {
      throw new Error('legacy_cell_fence_attempt_exists')
    }
    if (
      !runtime ||
      !fence ||
      text(runtime, 'cell_incarnation') !== cellIncarnation ||
      text(fence, 'cell_incarnation') !== cellIncarnation ||
      integer(runtime, 'last_heartbeat_at') > now - context.heartbeatTtlMs ||
      integer(fence, 'attested_at') < integer(runtime, 'last_heartbeat_at') ||
      integer(fence, 'expires_at') <= now
    ) {
      throw new Error('legacy_cell_fence_not_active')
    }
    await transaction.query(
      `INSERT INTO relay_cell_legacy_fence_adoptions
         (cell_id, cell_incarnation, attested_at, expires_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT (cell_id) DO UPDATE SET
           cell_incarnation = excluded.cell_incarnation,
           attested_at = excluded.attested_at,
           expires_at = excluded.expires_at`,
      [cellId, cellIncarnation, now, integer(fence, 'expires_at')]
    )
  })
}

export async function cellHasActiveFence(
  context: AssignmentStoreContext,
  cellId: string
): Promise<boolean> {
  const rows = await context.database.query(
    `SELECT fence.cell_id FROM relay_cell_fences fence
       JOIN relay_cells cell ON cell.cell_id = fence.cell_id
       JOIN relay_cell_runtime runtime ON runtime.cell_id = fence.cell_id
       WHERE fence.cell_id = ? AND cell.enabled = 0
         AND fence.cell_incarnation = runtime.cell_incarnation
         AND fence.attested_at >= runtime.last_heartbeat_at
         AND fence.expires_at > ?`,
    [cellId, context.now()]
  )
  return rows.length === 1
}

export async function requireCellFence(
  transaction: RelayDatabase,
  cellId: string,
  runtime: SqlRow | undefined,
  now: number
): Promise<void> {
  const fence = (
    await transaction.queryLocked(`SELECT * FROM relay_cell_fences WHERE cell_id = ?`, [cellId])
  )[0]
  if (
    !fence ||
    !runtime ||
    text(fence, 'cell_incarnation') !== text(runtime, 'cell_incarnation') ||
    integer(fence, 'attested_at') < integer(runtime, 'last_heartbeat_at') ||
    integer(fence, 'expires_at') <= now
  ) {
    throw new Error('cell_fence_attestation_missing')
  }
}

type CommittedCellFence = {
  transaction: RelayDatabase
  cellId: string
  cellIncarnation: string
  attemptId: string
  attestedAt: number
  expiresAt: number
}

export async function recordCommittedCellFence({
  transaction,
  cellId,
  cellIncarnation,
  attemptId,
  attestedAt,
  expiresAt
}: CommittedCellFence): Promise<void> {
  await transaction.query(
    `INSERT INTO relay_cell_committed_fences
       (cell_id, attempt_id, cell_incarnation, attested_at, expires_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (cell_id) DO UPDATE SET
         attempt_id = excluded.attempt_id,
         cell_incarnation = excluded.cell_incarnation,
         attested_at = excluded.attested_at,
         expires_at = excluded.expires_at`,
    [cellId, attemptId, cellIncarnation, attestedAt, expiresAt]
  )
}

export async function cellHasCommittedFence(
  database: RelayDatabase,
  cellId: string,
  now: number
): Promise<boolean> {
  const rows = await database.query(
    `SELECT committed.cell_id
       FROM relay_cell_committed_fences committed
       JOIN relay_cell_fence_attempts attempt
         ON attempt.attempt_id = committed.attempt_id
       JOIN relay_cell_fences fence ON fence.cell_id = committed.cell_id
       JOIN relay_cell_runtime runtime ON runtime.cell_id = committed.cell_id
       JOIN relay_cells cell ON cell.cell_id = committed.cell_id
       WHERE committed.cell_id = ?
         AND attempt.completed_at IS NOT NULL
         AND attempt.aborted_at IS NULL
         AND cell.enabled = 0
         AND committed.cell_incarnation = runtime.cell_incarnation
         AND fence.cell_incarnation = committed.cell_incarnation
         AND committed.attested_at >= runtime.last_heartbeat_at
         AND committed.expires_at > ?
         AND fence.expires_at > ?`,
    [cellId, now, now]
  )
  return rows.length === 1
}

export async function deadCellFenceRequirement(
  database: RelayDatabase,
  identity: AssignmentIdentity,
  cellId: string,
  assignmentEpoch: number
): Promise<{ capped: boolean; pinned: boolean }> {
  const row = (
    await database.query(
      `SELECT
           CASE WHEN EXISTS (
             SELECT 1 FROM relay_cell_connection_limits limits
             WHERE limits.cell_id = ?
           ) THEN 1 ELSE 0 END AS capped,
           CASE WHEN EXISTS (
             SELECT 1 FROM relay_post_drain_migration_pins pin
             JOIN relay_assignment_migrations migration
               ON migration.user_id = pin.user_id
              AND migration.relay_host_id = pin.relay_host_id
              AND migration.assignment_epoch = pin.assignment_epoch
             WHERE pin.user_id = ? AND pin.relay_host_id = ?
               AND pin.assignment_epoch = ?
               AND pin.target_cell_id = ?
               AND migration.completed_at IS NULL
               AND migration.aborted_at IS NULL
           ) THEN 1 ELSE 0 END AS pinned`,
      [cellId, identity.userId, identity.relayHostId, assignmentEpoch, cellId]
    )
  )[0]
  if (!row) {
    return { capped: false, pinned: false }
  }
  return { capped: integer(row, 'capped') === 1, pinned: integer(row, 'pinned') === 1 }
}
