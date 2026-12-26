import type { RelayClientSocket } from '../../../../../src/shared/remote-runtime/relay/client/relay-client-platform'
import { MOBILE_RELAY_CLOSE_CODE } from '../../../../../src/shared/remote-runtime/relay/mobile-relay-close-codes'
import { relayFrontDoorHost } from './relay-front-doors'

export type Leg = {
  host: string | null
  startedAt: number
  socket: RelayClientSocket | null
  opened: boolean
  failed: boolean
  /** Its credential went in the upgrade headers, not as a first frame the edge waits only 2 s for. */
  headerAuth: boolean
  heard: boolean
  refused: boolean
  close: { code: number; reason: string } | null
}

export function createLeg(url: string, headerAuth: boolean): Leg {
  return {
    host: relayFrontDoorHost(url),
    startedAt: Date.now(),
    socket: null,
    opened: false,
    failed: false,
    headerAuth,
    heard: false,
    refused: false,
    close: null
  }
}

/** The edge closes a first frame that came too late with the code it refuses credentials with. */
export function closeEvidence(leg: Leg): Leg['close'] {
  const tooLate =
    leg.close?.code === MOBILE_RELAY_CLOSE_CODE.BAD_OUTER_CREDENTIAL &&
    !leg.headerAuth &&
    !leg.heard
  return leg.close && tooLate ? { ...leg.close, code: 1006 } : leg.close
}
