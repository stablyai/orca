/** A reconnect that found the same orcad on the same port keeps its bridge; only its facts change. */
import type { WslOrcadConnection } from './wsl-orcad-connection-types'
import type { WslOrcadLaunch } from '../wsl-orcad-launch-contract'

/** The connection with the launch's facts and offer, or null when none of them changed. */
export function refreshedWslOrcadConnection(
  connection: WslOrcadConnection,
  launch: Extract<WslOrcadLaunch, { outcome: 'ready' }>,
  pairingOffer: string
): WslOrcadConnection | null {
  const deferredUpdate = launch.deferredUpdate ?? null
  const { fullVersion, pid, linuxUser, defaultLinuxUser } = launch
  const changed =
    pairingOffer !== connection.pairingOffer ||
    fullVersion !== connection.fullVersion ||
    pid !== connection.pid ||
    linuxUser !== connection.linuxUser ||
    defaultLinuxUser !== connection.defaultLinuxUser ||
    JSON.stringify(deferredUpdate) !== JSON.stringify(connection.deferredUpdate)
  if (!changed) {
    return null
  }
  return {
    ...connection,
    pairingOffer,
    fullVersion,
    pid,
    linuxUser,
    defaultLinuxUser,
    deferredUpdate
  }
}
