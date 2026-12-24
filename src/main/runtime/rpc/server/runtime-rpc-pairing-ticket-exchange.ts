import type {
  ExchangePairingTicketParams,
  ExchangePairingTicketResult
} from '../../../../shared/remote-runtime/pairing/ticket-exchange-contract'
import { PairingTicketExchangeError } from './pairing/pairing-ticket-exchange'
import type { DeviceRegistry } from './pairing/device-registry'
import type { AuthenticatedMobileSocket } from '../mobile/mobile-socket-wiring'
import { recordMobileOutcome } from '../../../telemetry/mobile-outcome-rollup'

function isDirectMobileDevice(socket: AuthenticatedMobileSocket): boolean {
  return (
    socket.device.scope === 'mobile' && !socket.device.botShare && !socket.device.parentDeviceId
  )
}

/** Only a socket that signed in with the pairing token itself may propose its replacement. */
export function exchangeSocketPairingTicket(
  registry: DeviceRegistry,
  socket: AuthenticatedMobileSocket,
  params: ExchangePairingTicketParams
): ExchangePairingTicketResult {
  const observe = isDirectMobileDevice(socket)
  const presentedToken = socket.device.deviceToken
  if (presentedToken === undefined || !registry.resolveAuthenticatedPrincipal(socket.device)) {
    if (observe) {
      recordMobileOutcome({
        feature: 'pair_exchange',
        result: 'failure',
        reason: 'unauthorized'
      })
    }
    throw new Error('unauthorized')
  }
  try {
    registry.exchangePairingTicket(socket.device.deviceId, presentedToken, params.deviceToken)
  } catch (error) {
    if (observe) {
      recordMobileOutcome({
        feature: 'pair_exchange',
        result: 'failure',
        reason: error instanceof PairingTicketExchangeError ? error.code : 'exchange_failed'
      })
    }
    throw error
  }
  if (observe) {
    recordMobileOutcome({ feature: 'pair_exchange', result: 'success' })
  }
  return { deviceId: socket.device.deviceId }
}
