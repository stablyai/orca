import { RELAY_ADMISSION_BUDGETS } from '@orca-cloud/relay-contract/admission-budgets'
import { ASSIGNMENT_CONNECTION_HEADROOM_QUERY } from '../assignment-connection-headroom-query.js'
import { integer, optionalInteger, optionalText, text } from '../assignment-rows.js'
import type { AssignmentStoreContext } from '../assignment-store-context.js'
import type { RelayDatabase } from '../../database/database.js'

export async function connectionHeadroomByCell(
  context: AssignmentStoreContext,
  database: RelayDatabase,
  cellId?: string
): Promise<Map<string, boolean>> {
  const now = context.now()
  const rows = await database.query(
    cellId === undefined
      ? ASSIGNMENT_CONNECTION_HEADROOM_QUERY
      : `${ASSIGNMENT_CONNECTION_HEADROOM_QUERY} WHERE limits.cell_id = ?`,
    cellId === undefined ? [] : [cellId]
  )
  return new Map(
    rows.map((row) => {
      const heartbeat = optionalInteger(row, 'last_heartbeat_at')
      const hasFreshTelemetry =
        heartbeat !== undefined &&
        heartbeat > now - context.heartbeatTtlMs &&
        optionalText(row, 'connection_incarnation') === optionalText(row, 'current_incarnation')
      const hasHeadroom =
        hasFreshTelemetry &&
        integer(row, 'enforced_connection_units') +
          integer(row, 'outstanding_reservations') +
          integer(row, 'unobserved_bound') <
          integer(row, 'effective_hard_cap') - RELAY_ADMISSION_BUDGETS.reservedHostControls
      return [text(row, 'cell_id'), hasHeadroom] as const
    })
  )
}

export async function cellHasConnectionHeadroom(
  context: AssignmentStoreContext,
  database: RelayDatabase,
  cellId: string
): Promise<boolean> {
  return (await connectionHeadroomByCell(context, database, cellId)).get(cellId) !== false
}

export async function assertCellConnectionHeadroom(
  context: AssignmentStoreContext,
  database: RelayDatabase,
  cellId: string
): Promise<void> {
  if (!(await cellHasConnectionHeadroom(context, database, cellId))) {
    throw new Error('relay_connection_headroom_exhausted')
  }
}
