/** A reconnect that found the same orcad on the same port keeps its bridge; only its facts change. */
import type { WslOrcadConnection } from './wsl-orcad-connection-types'
import type { WslOrcadLaunch } from './wsl-orcad-launch-contract'

/** The connection with the launch's facts and offer, or null when none of them changed. */
export function refreshedWslOrcadConnection(
  connection: WslOrcadConnection,
  launch: Extract<WslOrcadLaunch, { outcome: 'ready' }>,
  pairingOffer: string
): WslOrcadConnection | null {
  const deferredUpdate = launch.deferredUpdate ?? null
  const changed =
    pairingOffer !== connection.pairingOffer ||
    launch.fullVersion !== connection.fullVersion ||
    launch.pid !== connection.pid ||
    JSON.stringify(deferredUpdate) !== JSON.stringify(connection.deferredUpdate)
  if (!changed) {
    return null
  }
  const { fullVersion, pid } = launch
  return { ...connection, pairingOffer, fullVersion, pid, deferredUpdate }
}
