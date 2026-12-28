import { RELAY_DEFAULT_REGION } from '@orca-cloud/relay-contract/relay-regions'
import { integer, optionalInteger, optionalRelayRegion, text } from './assignment-rows.js'
import type { AssignmentStoreContext } from './assignment-store-context.js'
import type { AssignmentIdentity, ResolvedRelayAssignment } from './assignment-types.js'
import { cellIsLive } from './placement/cell-liveness.js'
import { rollIsolationIsCurrent } from './placement/pinned-cell-admission.js'
import { isCellAdmissionState } from '../cell/admission/cell-admission-selector.js'

export type HostWhereaboutsRow = {
  cellId: string
  assignmentEpoch: number
  leaseExpiresAt: number
  openMigration: {
    sourceCellId: string
    targetCellId: string
    previousEpoch: number
    assignmentEpoch: number
    expiresAt: number
    targetRegisteredAt: number | null
  } | null
}

export async function resolve(
  context: AssignmentStoreContext,
  identity: AssignmentIdentity,
  // Director reconnect verification only: the same read classifies a host whose
  // home is roll-isolated, so the drain-return lane costs no extra query.
  options: { classifyHomeRollIsolation?: boolean } = {}
): Promise<ResolvedRelayAssignment | null> {
  const classify = options.classifyHomeRollIsolation === true
  const rows = await context.database.query(
    `SELECT assignment.*, cell.cell_url, region.region${
      classify
        ? `, home_admission.admission_state AS home_admission_state,
         home_admission.roll_isolated_at AS home_roll_isolated_at,
         CASE WHEN home_admission.roll_isolated_at IS NULL THEN 0
           WHEN EXISTS (
             SELECT 1 FROM relay_assignment_migrations migration
             WHERE migration.user_id = assignment.user_id
               AND migration.relay_host_id = assignment.relay_host_id
               AND migration.completed_at IS NULL AND migration.aborted_at IS NULL
           ) THEN 1 ELSE 0 END AS home_open_migrations`
        : ''
    }
       FROM relay_assignments assignment
       JOIN relay_cells cell ON cell.cell_id = assignment.cell_id
       LEFT JOIN relay_cell_regions region ON region.cell_id = cell.cell_id${
         classify
           ? `
       LEFT JOIN relay_cell_admission home_admission
         ON home_admission.cell_id = assignment.cell_id`
           : ''
       }
       WHERE assignment.user_id = ? AND assignment.relay_host_id = ?`,
    [identity.userId, identity.relayHostId]
  )
  const row = rows[0]
  const now = context.now()
  if (!row) {
    return null
  }
  if (
    context.requireLiveCells &&
    !(await cellIsLive(context, context.database, text(row, 'cell_id'), now))
  ) {
    return null
  }
  const homeAdmissionState = row['home_admission_state']
  return {
    ...identity,
    cellId: text(row, 'cell_id'),
    cellUrl: text(row, 'cell_url'),
    region: optionalRelayRegion(row, 'region') ?? RELAY_DEFAULT_REGION,
    assignmentEpoch: integer(row, 'assignment_epoch'),
    leaseExpiresAt: integer(row, 'lease_expires_at'),
    ...(classify &&
    isCellAdmissionState(homeAdmissionState) &&
    // A migration owns this epoch; the sticky path keeps the pin, so it is not a drain return.
    integer(row, 'migration_leases') === 0 &&
    integer(row, 'home_open_migrations') === 0 &&
    rollIsolationIsCurrent(
      {
        state: homeAdmissionState,
        rollIsolatedAt: optionalInteger(row, 'home_roll_isolated_at')
      },
      now
    )
      ? { homeCellRollIsolated: true }
      : {})
  }
}

export async function verifyCellAssignment(
  context: AssignmentStoreContext,
  input: AssignmentIdentity & {
    cellId: string
    assignmentEpoch: number
    allowUnassignedBootstrap?: boolean
  }
): Promise<boolean> {
  const rows = await context.database.query(
    `SELECT cell_id, assignment_epoch FROM relay_assignments
       WHERE user_id = ? AND relay_host_id = ?`,
    [input.userId, input.relayHostId]
  )
  if (!rows[0]) {
    return input.allowUnassignedBootstrap === true && input.assignmentEpoch === 1
  }
  return (
    text(rows[0], 'cell_id') === input.cellId &&
    integer(rows[0], 'assignment_epoch') === input.assignmentEpoch
  )
}

// On-call "where is host X: primary-key reads only, no liveness filter.
export async function hostWhereabouts(
  context: AssignmentStoreContext,
  identity: AssignmentIdentity
): Promise<HostWhereaboutsRow | null> {
  const row = (
    await context.database.query(
      `SELECT cell_id, assignment_epoch, lease_expires_at FROM relay_assignments
         WHERE user_id = ? AND relay_host_id = ?`,
      [identity.userId, identity.relayHostId]
    )
  )[0]
  if (!row) {
    return null
  }
  const migrations = await context.database.query(
    `SELECT source_cell_id, target_cell_id, previous_epoch, assignment_epoch, expires_at,
              target_registered_at
       FROM relay_assignment_migrations
       WHERE user_id = ? AND relay_host_id = ? AND completed_at IS NULL AND aborted_at IS NULL
       ORDER BY assignment_epoch DESC LIMIT 1`,
    [identity.userId, identity.relayHostId]
  )
  const migration = migrations[0]
  return {
    cellId: text(row, 'cell_id'),
    assignmentEpoch: integer(row, 'assignment_epoch'),
    leaseExpiresAt: integer(row, 'lease_expires_at'),
    openMigration: migration
      ? {
          sourceCellId: text(migration, 'source_cell_id'),
          targetCellId: text(migration, 'target_cell_id'),
          previousEpoch: integer(migration, 'previous_epoch'),
          assignmentEpoch: integer(migration, 'assignment_epoch'),
          expiresAt: integer(migration, 'expires_at'),
          targetRegisteredAt: optionalInteger(migration, 'target_registered_at') ?? null
        }
      : null
  }
}
