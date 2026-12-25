import { RELAY_PROTOCOL_LIMITS } from '@orca-cloud/relay-contract/protocol-limits'
import type { Context } from 'hono'
import { RelayCellInReserveModeError } from '../cell/reservations/cell-reserve-modes.js'
import type { RelayConfig } from '../config.js'
import { isRelayDatabaseTransientError } from '../database/relay-database-transient-error.js'
import { operationError } from './operation-error.js'

export type RejectAdminOperation = (
  context: Context,
  error: unknown,
  status: 404 | 409
) => Response

// Rollout tooling retries only 503; classify transient admin DB failures like public routes while preserving other route mappings.
export function createAdminOperationRejector(config: RelayConfig): RejectAdminOperation {
  return (context, error, status) => {
    // The reserve-mode set could not be read: retry, as for a database blip.
    const unknownReserveSet = error instanceof RelayCellInReserveModeError && error.cellId === null
    if (!isRelayDatabaseTransientError(error) && !unknownReserveSet) {
      return context.json({ error: operationError(error) }, status)
    }
    context.header('Retry-After', String(config.publicAssignmentRetryAfterSeconds))
    return context.json({ error: 'database_temporarily_unavailable' }, 503)
  }
}

export function requestTooLarge(contentLength: string | undefined): boolean {
  return Number(contentLength ?? 0) > RELAY_PROTOCOL_LIMITS.maxHttpBodyBytes
}
