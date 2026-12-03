import type { DeviceEntry } from '../server/pairing/device-entry'
import type { DeviceRegistry } from '../server/pairing/device-registry'
import { devicePrincipalOf } from '../server/pairing/device-principal'
import type { E2EEAuthenticatedDevice } from '../server/mobile-e2ee-authenticated-device'
import type { DeviceKeyResolution } from './e2ee/mobile-e2ee-auth-validation'
import type { MobileSocketTransportMetadata } from './mobile-socket-wiring'

function toAuthenticatedDevice(device: DeviceEntry): E2EEAuthenticatedDevice {
  return {
    ...devicePrincipalOf(device),
    pairingReach: device.pairingReach,
    ...(device.token !== undefined ? { deviceToken: device.token } : {})
  }
}

export function createMobileDeviceAuthResolvers(
  deviceRegistry: DeviceRegistry,
  metadata: MobileSocketTransportMetadata
): {
  resolveAuthenticatedDevice: (token: string) => E2EEAuthenticatedDevice | null
  resolveAuthenticatedDeviceKey: (deviceId: string) => DeviceKeyResolution<E2EEAuthenticatedDevice>
} {
  return {
    resolveAuthenticatedDevice: (token) => {
      const device = deviceRegistry.validateToken(token)
      if (!device) {
        return null
      }
      // Outer relay authorization cannot choose Orca identity; E2EE resolves the device before readiness.
      if (metadata.transport === 'relay' && metadata.relayDeviceId !== device.deviceId) {
        return null
      }
      return toAuthenticatedDevice(device)
    },
    resolveAuthenticatedDeviceKey: (deviceId) => {
      const lookup = deviceRegistry.lookupDeviceKey(deviceId)
      if (lookup.kind !== 'found') {
        return lookup
      }
      // Enforce token auth's Relay binding; forks inherit it. Never answer unknown for an existing device or the client deletes its key.
      if (
        metadata.transport === 'relay' &&
        metadata.relayDeviceId !== lookup.device.deviceId &&
        metadata.relayDeviceId !== lookup.device.forkedFrom
      ) {
        return { kind: 'refused' }
      }
      return {
        kind: 'found',
        device: toAuthenticatedDevice(lookup.device),
        devicePublicKeyB64: lookup.device.devicePublicKeyB64
      }
    }
  }
}
