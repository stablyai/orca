import { RELAY_DEFAULT_REGION } from '@orca-cloud/relay-contract/relay-regions'
import { integer, text } from '../../assignment/assignment-rows.js'
import type { AssignmentStoreContext } from '../../assignment/assignment-store-context.js'
import {
  cellAdmissionState,
  type CellAdmissionState,
  ensureCellAdmission,
  setCellAdmissionBeforeBoundary,
  stateFromEnabled,
  synchronizeCellAdmissionBoundary
} from './cell-admission-selector.js'
import { writeCellConnectionLimit } from './cell-connection-cap.js'
import type { RelayCellConfig } from '../../config.js'
import type { RelayTransactionOptions } from '../../database/database.js'

export async function reconcileCells(
  context: AssignmentStoreContext,
  cells: RelayCellConfig[],
  disableMissing = true
): Promise<void> {
  await reconcileCellsWithOptions(context, cells, disableMissing)
}

export async function reconcileCellsAtStartup(
  context: AssignmentStoreContext,
  cells: RelayCellConfig[]
): Promise<void> {
  await reconcileCellsWithOptions(context, cells, false, { reportRetries: false })
}

async function reconcileCellsWithOptions(
  context: AssignmentStoreContext,
  cells: RelayCellConfig[],
  disableMissing: boolean,
  transactionOptions?: RelayTransactionOptions
): Promise<void> {
  const now = context.now()
  await context.database.transaction(async (transaction) => {
    await transaction.queryLocked(`SELECT cell_id FROM relay_cells ORDER BY cell_id ASC`)
    // Capacity rows share one global lock order with assignment transactions.
    for (const cell of [...cells].sort((left, right) => left.id.localeCompare(right.id))) {
      // Operator-owned enabled state and tagged URLs must survive revision restarts.
      await transaction.query(
        `INSERT INTO relay_cells
           (cell_id, cell_url, enabled, capacity_requests, reserved_requests,
            observed_requests, last_heartbeat_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT (cell_id) DO UPDATE SET
             capacity_requests = excluded.capacity_requests,
             last_heartbeat_at = excluded.last_heartbeat_at,
             updated_at = excluded.updated_at`,
        [
          cell.id,
          cell.url,
          cell.initiallyEnabled === false ? 0 : 1,
          cell.capacityRequests,
          0,
          0,
          now,
          now
        ]
      )
      await transaction.query(
        `INSERT INTO relay_cell_regions (cell_id, region) VALUES (?, ?)
           ON CONFLICT (cell_id) DO UPDATE SET region = excluded.region`,
        [cell.id, cell.region ?? RELAY_DEFAULT_REGION]
      )
      await ensureCellAdmission(
        transaction,
        cell.id,
        stateFromEnabled(cell.initiallyEnabled !== false),
        now
      )
      await writeCellConnectionLimit(transaction, cell, now)
    }
    const current = await transaction.query(
      `SELECT cell_id, enabled FROM relay_cells ORDER BY cell_id ASC`
    )
    for (const row of current) {
      await ensureCellAdmission(
        transaction,
        text(row, 'cell_id'),
        stateFromEnabled(integer(row, 'enabled') === 1),
        now
      )
    }
    if (disableMissing) {
      const ids = new Set(cells.map(({ id }) => id))
      for (const row of current) {
        const id = text(row, 'cell_id')
        if (!ids.has(id) && (await cellAdmissionState(transaction, id)) !== 'existing-only') {
          await setCellAdmissionBeforeBoundary(transaction, id, 'existing-only', now)
        }
      }
    }
    await synchronizeCellAdmissionBoundary(transaction, now)
  }, transactionOptions)
}

export async function configureCell(
  context: AssignmentStoreContext,
  cell: RelayCellConfig,
  admission: boolean | CellAdmissionState
): Promise<void> {
  const now = context.now()
  const state = typeof admission === 'boolean' ? stateFromEnabled(admission) : admission
  await context.database.transaction(async (transaction) => {
    const cells = await transaction.queryLocked(`SELECT * FROM relay_cells ORDER BY cell_id ASC`)
    const current = cells.find((row) => text(row, 'cell_id') === cell.id)
    if (current && integer(current, 'reserved_requests') > cell.capacityRequests) {
      throw new Error('cell_capacity_below_reserved')
    }
    // Deploy automation owns tagged URLs; a restarted revision must not overwrite them.
    await transaction.query(
      `INSERT INTO relay_cells
         (cell_id, cell_url, enabled, capacity_requests, reserved_requests,
          observed_requests, last_heartbeat_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (cell_id) DO UPDATE SET
           cell_url = excluded.cell_url,
           enabled = excluded.enabled,
           capacity_requests = excluded.capacity_requests,
           updated_at = excluded.updated_at`,
      [cell.id, cell.url, state === 'existing-only' ? 0 : 1, cell.capacityRequests, 0, 0, now, now]
    )
    await transaction.query(
      `INSERT INTO relay_cell_regions (cell_id, region) VALUES (?, ?)
         ON CONFLICT (cell_id) DO UPDATE SET region = excluded.region`,
      [cell.id, cell.region ?? RELAY_DEFAULT_REGION]
    )
    await ensureCellAdmission(transaction, cell.id, state, now)
    await setCellAdmissionBeforeBoundary(transaction, cell.id, state, now)
    await writeCellConnectionLimit(transaction, cell, now)
  })
}

export async function setCellEnabled(
  context: AssignmentStoreContext,
  cellId: string,
  enabled: boolean
): Promise<void> {
  await setCellAdmissionState(context, cellId, stateFromEnabled(enabled))
}

export async function setCellAdmissionState(
  context: AssignmentStoreContext,
  cellId: string,
  state: CellAdmissionState
): Promise<void> {
  await context.database.transaction(
    async (transaction) =>
      await setCellAdmissionBeforeBoundary(transaction, cellId, state, context.now())
  )
}
