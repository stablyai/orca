import type { ConnectorDeliveryResult } from '../../shared/connectors/connector-cloud-contract'

/** Thrown by a handler that can't tell yet: its delivery isn't answered, so the cloud hands it out again. */
export class DeliverAgainError extends Error {}

/** What such a delivery settles with here; never sent. */
export const DELIVER_AGAIN: ConnectorDeliveryResult = { outcome: 'refused', reason: 'try_again' }

export function resultOfError(error: unknown): ConnectorDeliveryResult {
  if (error instanceof DeliverAgainError) {
    return DELIVER_AGAIN
  }
  return {
    outcome: 'refused',
    reason: error instanceof Error && error.message ? error.message : 'failed'
  }
}
