import {
  DELEGATED_PHONE_NAME_MAX_CHARS,
  type DelegatedPhone
} from '../../../../shared/remote-runtime/pairing/delegated-mobile-device-contract'
import { sliceAtCodeUnitLimit } from '../../../../shared/text/surrogate-safe-text-slice'
import type { DeviceRegistry } from './pairing/device-registry'

/** This desktop's own paired phones, as every relayed server is told of them. Null when the
 *  registry is missing or unreadable: an empty list would revoke every phone. */
export function relayedPhoneRoster(
  registry: DeviceRegistry | null,
  computerName: string
): DelegatedPhone[] | null {
  if (!registry?.isReadable()) {
    return null
  }
  return registry
    .listDevices()
    .filter(
      // Phones delegated by another desktop remain that desktop's relay responsibility.
      // Keep still-authorized bearer anchors until their bearer is actually retired on keyed sign-in.
      (device) =>
        device.scope === 'mobile' &&
        device.lastSeenAt > 0 &&
        device.parentDeviceId === undefined &&
        device.bearerRetired !== true
    )
    .map((device) => ({
      phoneKey: device.deviceId,
      name: sliceAtCodeUnitLimit(
        `${device.name} via ${computerName}`,
        DELEGATED_PHONE_NAME_MAX_CHARS
      )
    }))
}
