import type {
  DelegatedMobileDeviceSyncResult,
  DelegatedPhone
} from '../../../../../shared/remote-runtime/pairing/delegated-mobile-device-contract'
import type { DeclaredDesktopClients } from './declared-desktop-clients'
import { droppedDelegatedPhones, mayMintDelegatedDevices } from './delegated-mobile-devices'
import type { DeviceEntry } from './device-entry'
import type { HostPairingIdentity } from './host-pairing-identity'
import { hostsRuntimeChildren } from './wsl-orcad-runtime-children'

/** The phones a paired desktop relays here, each a device of its own under that desktop's row. */
export class DelegatedPhoneSync {
  constructor(
    private readonly host: {
      identity: Pick<HostPairingIdentity, 'deviceRegistry'>
      desktopClients: Pick<DeclaredDesktopClients, 'instanceOf'>
      removeDevices: (devices: readonly DeviceEntry[]) => boolean
    }
  ) {}

  /** Make the syncing installation's phones under `parentDeviceId` exactly `phones`; dropped ones are
   *  fully revoked. Several desktops can share one row, so another installation's phones stay. */
  sync(
    parentDeviceId: string,
    phones: readonly DelegatedPhone[],
    caller: { connectionId?: string; clientInstanceId?: string } = {}
  ): DelegatedMobileDeviceSyncResult {
    // The declaration is fire-and-forget, so an older desktop's first sync may arrive before it.
    const originClientInstanceId =
      caller.clientInstanceId ??
      (caller.connectionId === undefined
        ? undefined
        : this.host.desktopClients.instanceOf(caller.connectionId))
    const registry = this.host.identity.deviceRegistry
    const parent = registry?.getDevice(parentDeviceId)
    if (!registry || !parent || !mayMintDelegatedDevices(parent)) {
      throw new Error('delegated_device_parent_unavailable')
    }
    // Runtime children only on a desktop's own WSL orcad; elsewhere they are dropped, never minted.
    const wanted = hostsRuntimeChildren() ? phones : phones.filter((p) => p.scope !== 'runtime')
    const dropped = droppedDelegatedPhones(
      registry.listDevices(),
      parentDeviceId,
      wanted,
      originClientInstanceId
    )
    if (!this.host.removeDevices(dropped)) {
      throw new Error('delegated_device_revoke_failed')
    }

    let devices = registry.upsertDelegatedMobileDevices(parent, wanted, originClientInstanceId)
    // A child removed on disk meanwhile is dropped by the save; one rerun mints it fresh.
    if (devices.length < wanted.length) {
      const current = registry.getDevice(parentDeviceId)
      if (!current || !mayMintDelegatedDevices(current)) {
        throw new Error('delegated_device_parent_unavailable')
      }
      devices = registry.upsertDelegatedMobileDevices(current, wanted, originClientInstanceId)
    }
    return {
      devices: devices.map((device) => ({
        phoneKey: device.phoneKey,
        deviceId: device.deviceId,
        token: device.token
      }))
    }
  }
}
