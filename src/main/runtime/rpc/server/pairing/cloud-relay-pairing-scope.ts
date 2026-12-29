import type { RelayRevokeOutbox } from '../../../mobile-cloud-relay/pairing/relay-revoke-outbox'
import type { DeviceEntry } from './device-entry'
import type { DeviceRegistry } from './device-registry'

/** Before a cloud server switch: stamps legacy relay pairings with the director they were made on,
 *  and returns the relay-paired phones to revoke there. */
export function scopeCloudRelayPairings(
  registry: DeviceRegistry | null | undefined,
  outbox: RelayRevokeOutbox,
  relayDirectorUrl: string | null
): DeviceEntry[] {
  if (!registry) {
    throw new Error('device_registry_unavailable')
  }
  const devices = registry
    .listDevices()
    .filter((device) => device.scope === 'mobile' && device.relayBinding)
  if (
    !relayDirectorUrl &&
    (outbox.hasUnscopedBindings() ||
      devices.some((device) => !device.relayBinding?.relayDirectorUrl))
  ) {
    throw new Error(
      'Restore the previous relay server configuration before switching servers; legacy relay bindings have no known director.'
    )
  }
  if (relayDirectorUrl) {
    outbox.bindUnscopedTo(relayDirectorUrl)
  }
  for (const device of devices) {
    if (relayDirectorUrl && device.relayBinding && !device.relayBinding.relayDirectorUrl) {
      registry.setRelayBinding(device.deviceId, { ...device.relayBinding, relayDirectorUrl })
    }
  }
  return devices
    .map((device) => registry.getDevice(device.deviceId))
    .filter((device): device is DeviceEntry => device !== null)
}
