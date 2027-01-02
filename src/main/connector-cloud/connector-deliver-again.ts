import { DeliverAgainError } from '#shared/connectors/deliver-again-error'
import type { ConnectorDeliveryResult } from '#shared/connectors/connector-cloud-contract'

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
