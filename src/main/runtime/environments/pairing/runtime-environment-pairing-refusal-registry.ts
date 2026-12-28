import { isHostKeyMismatchError } from '#shared/remote-runtime/requests/remote-runtime-request-frames'

/** Register recovery here to keep status owners and control sockets independent of SSH tunnel imports. */
export type RefusedPairingRecovery = (
  environmentId: string,
  /** The paired server refused this pairing, or another server answered in its place. */
  cause: 'refused' | 'wrong-server'
) => Promise<'built' | 'repaired' | null> | null
export type SharedControlRefusalHandler = (
  environmentId: string,
  refusedPairingKey: string
) => Promise<'retry' | 'stop' | null> | null
/** Null: no managed route; `lost`: the paired server is still not proven behind it. */
export type RouteRecheck = 'proven' | 'lost' | 'stop' | null
export type RouteRecheckHandler = (
  environmentId: string,
  pairingKey: string
) => Promise<RouteRecheck>

let recovery: RefusedPairingRecovery = () => null
let sharedControlHandler: SharedControlRefusalHandler = () => null
let routeHandler: RouteRecheckHandler = async () => null
let connectRequested: (environmentId: string) => void = () => {}

export function setRefusedPairingHandlers(handlers: {
  recover: RefusedPairingRecovery
  sharedControl: SharedControlRefusalHandler
  recheckRoute: RouteRecheckHandler
  connectRequested: (environmentId: string) => void
}): void {
  recovery = handlers.recover
  sharedControlHandler = handlers.sharedControl
  routeHandler = handlers.recheckRoute
  connectRequested = handlers.connectRequested
}

/** Explicit Connect must bypass a cached failed re-pair. */
export function noteRuntimeEnvironmentConnectRequested(environmentId: string): void {
  connectRequested(environmentId)
}

/** Null when nobody can pair this server again, so the refusal stands. */
export function recoverRefusedPairing(
  environmentId: string,
  cause: 'refused' | 'wrong-server' = 'refused'
): Promise<'built' | 'repaired' | null> | null {
  return recovery(environmentId, cause)
}

/** A promise means the handler owns recovery of the refused socket. */
export function handleSharedControlRefusal(
  environmentId: string,
  refusedPairingKey: string
): Promise<'retry' | 'stop' | null> | null {
  return sharedControlHandler(environmentId, refusedPairingKey)
}

/** Once another server answered, every failed dial rechecks the route until the paired one is proven. */
export function sharedControlRouteRecheck(
  environmentId: string,
  pairingKey: string
): (refused: Error) => Promise<'retry' | 'stop' | null> | null {
  let lost = false
  return (refused) => {
    if (!lost && !isHostKeyMismatchError(refused)) {
      return null
    }
    lost = true
    return routeHandler(environmentId, pairingKey).then((outcome) => {
      lost = outcome === 'lost'
      return outcome === 'proven' || outcome === 'lost' ? 'retry' : outcome
    })
  }
}
