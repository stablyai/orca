import type { WslHostDeploymentRecord } from '#shared/remote-runtime/host-store/wsl-host-deployment-store'
import type { WslHostConnector } from './connecting/wsl-host-connector-contract'
import { toWslHostStatus } from './connecting/wsl-host-connection-record'
import type { WslHostStatusBoard } from './wsl-host-status-board'
import { wslBridgeOffline } from './wsl-bridge-offline'

/**
 * Turning the switch off once the bridge is offline disconnects every saved host and shows it closed,
 * as any host disconnect does: its terminals finish or detach on the host. Runtime calls are then
 * refused by `wslHostSwitchedOffRefusal`. Today (gate off) saved hosts keep serving.
 */
export async function closeWslHostsOnSwitchOff(
  enabled: boolean,
  connector: Pick<WslHostConnector, 'disconnect'> | null,
  records: readonly WslHostDeploymentRecord[],
  board: Pick<WslHostStatusBoard, 'set'>
): Promise<void> {
  if (enabled || !connector || !wslBridgeOffline()) {
    return
  }
  for (const record of records) {
    // Every host, not only connected ones: stopping its liveness watch also ends a reconnect
    // after a drop and keeps an in-flight connect from arming one (it never boots a distro).
    await connector.disconnect(record.distro).catch(() => {})
    // Closed for every saved host too, so none still reads as connecting or failed while off.
    board.set(toWslHostStatus(record, { state: 'closed' }, null))
  }
}
