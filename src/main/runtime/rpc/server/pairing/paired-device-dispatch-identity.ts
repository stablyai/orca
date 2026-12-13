import type { DeviceEntry } from './device-entry'

/** The paired device a request came from, as the dispatcher's context carries it. */
export function pairedDeviceDispatchIdentity(
  device: Pick<DeviceEntry, 'deviceId' | 'parentDeviceId'>
): {
  pairedDeviceId: string
  pairedDeviceParentId: string | undefined
} {
  return {
    pairedDeviceId: device.deviceId,
    pairedDeviceParentId: device.parentDeviceId
  }
}
