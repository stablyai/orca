import type { WslHostDeploymentRecord } from '../../../shared/remote-runtime/host-store/wsl-host-deployment-store'
import type { WslHostConnector } from './wsl-host-connector-contract'
import { toWslHostStatus } from './wsl-host-connection-record'
import type { WslHostStatusBoard } from './wsl-host-status-board'
import { wslBridgeOffline } from './wsl-bridge-offline'

/**
 * Turning the switch off once the bridge is offline disconnects every connected host (decision 4),
 * as any host disconnect does: its terminals finish or detach on the host. Runtime calls are then
 * refused by `wslHostSwitchedOffRefusal`. Today (gate off) saved hosts keep serving.
 */
export async function closeWslHostsOnSwitchOff(
  enabled: boolean,
  connector: Pick<WslHostConnector, 'get' | 'disconnect'> | null,
  records: readonly WslHostDeploymentRecord[],
  board: Pick<WslHostStatusBoard, 'set'>
): Promise<void> {
  if (enabled || !connector || !wslBridgeOffline()) {
    return
  }
  for (const record of records) {
    const connected = connector.get(record.distro) !== null
    // Every host, not only connected ones: stopping its liveness watch also ends a reconnect
    // after a drop and keeps an in-flight connect from arming one (it never boots a distro).
    await connector.disconnect(record.distro).catch(() => {})
    if (connected) {
      board.set(toWslHostStatus(record, { state: 'closed' }, null))
    }
  }
}
