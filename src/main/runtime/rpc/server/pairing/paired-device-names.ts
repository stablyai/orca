import { botShareGivenName } from '../../../../../shared/bots/chats/bot-home-of'
import { viewerDeviceOfView } from '../../../../bots/team-share/teammate-view-caller'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import type { DeclaredDesktopClients } from './declared-desktop-clients'
import type { DeviceOrcaAccount, PairedDeviceTypist } from './device-entry'
import type { HostPairingIdentity } from './host-pairing-identity'
import { pairedDeviceTypistOf } from './paired-device-typist'

/** What this host calls a paired device, and whose words its messages are. */
export class PairedDeviceNames {
  constructor(
    private readonly host: {
      identity: Pick<HostPairingIdentity, 'deviceRegistry' | 'botShareDevices'>
      listBots: OrcaRuntimeService['bots']['list']
      desktopClients: Pick<DeclaredDesktopClients, 'accountOfInstance'>
    }
  ) {}

  /** What a paired device is called: its row's name, or for a teammate's device (which has no row
   *  here) the teammate's name. */
  nameOf(deviceId: string): string | null {
    // A teammate's view of another's workspace is named as the device it runs beside.
    const device = viewerDeviceOfView(deviceId) ?? deviceId
    const share = this.host.identity.botShareDevices?.get(device)
    return share
      ? (this.typistOf(device)?.name ?? null)
      : (this.host.identity.deviceRegistry?.getDevice(device)?.name ?? null)
  }

  /** Who typed a paired device's message; see `pairedDeviceTypistOf`. */
  typistOf(
    deviceId: string,
    connectionClaim?: DeviceOrcaAccount | null
  ): PairedDeviceTypist | null {
    // A shared agent's teammate (their desktop or its phone) types as the account the share names,
    // in another teammate's workspace too.
    const teammate = this.host.identity.botShareDevices?.get(
      viewerDeviceOfView(deviceId) ?? deviceId
    )
    if (teammate) {
      const bot = this.host.listBots().find((entry) => entry.id === teammate.botId)
      return { id: teammate.accountId, name: botShareGivenName(bot ?? {}, teammate.accountId) }
    }
    const registry = this.host.identity.deviceRegistry
    return registry
      ? pairedDeviceTypistOf(
          deviceId,
          (id) => registry.getDevice(id),
          connectionClaim ?? null,
          (ownerId, instance) => this.host.desktopClients.accountOfInstance(ownerId, instance)
        )
      : null
  }
}
