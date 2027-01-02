import type { RelayClientSocket } from '#shared/remote-runtime/relay/client/relay-client-platform'
import { MOBILE_RELAY_CLOSE_CODE } from '#shared/remote-runtime/relay/mobile-relay-close-codes'
import { relayFrontDoorHost } from './relay-front-doors'

export type Leg = {
  host: string | null
  /** The address the phone was given, not the one it added itself. */
  given: boolean
  startedAt: number
  socket: RelayClientSocket | null
  opened: boolean
  failed: boolean
  /** Given up on. Android ignores a close while connecting, so it is closed again if it opens. */
  retired: boolean
  /** Its credential went in the upgrade headers, not as a first frame the edge waits only 2 s for. */
  headerAuth: boolean
  heard: boolean
  refused: boolean
  close: { code: number; reason: string } | null
}

export function createLeg(url: string, given: boolean, headerAuth: boolean): Leg {
  return {
    host: relayFrontDoorHost(url),
    given,
    startedAt: Date.now(),
    socket: null,
    opened: false,
    failed: false,
    retired: false,
    headerAuth,
    heard: false,
    refused: false,
    close: null
  }
}

export function retireLeg(leg: Leg): void {
  leg.retired = true
  leg.socket?.close()
}

/** The edge closes a first frame that came too late with the code it refuses credentials with. */
export function closeEvidence(leg: Leg): Leg['close'] {
  const tooLate =
    leg.close?.code === MOBILE_RELAY_CLOSE_CODE.BAD_OUTER_CREDENTIAL &&
    !leg.headerAuth &&
    !leg.heard
  return leg.close && tooLate ? { ...leg.close, code: 1006 } : leg.close
}
