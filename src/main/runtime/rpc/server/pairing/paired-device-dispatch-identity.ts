import type { DeviceEntry } from './device-entry'

/** The paired device a request came from, as the dispatcher's context carries it. A local-commands
 *  grant follows the device it was given to, so a credential fork answers as its origin. */
export function pairedDeviceDispatchIdentity(
  device: Pick<DeviceEntry, 'deviceId' | 'parentDeviceId' | 'forkedFrom'>
): {
  pairedDeviceId: string
  pairedDeviceParentId: string | undefined
  pairedDeviceOriginId: string
} {
  return {
    pairedDeviceId: device.deviceId,
    pairedDeviceParentId: device.parentDeviceId,
    pairedDeviceOriginId: device.forkedFrom ?? device.deviceId
  }
}
