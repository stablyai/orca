import type { DevicePrincipal } from './pairing/device-principal'
import type { DeviceEntry } from './pairing/device-entry'

export type E2EEAuthenticatedDevice = DevicePrincipal & {
  pairingReach?: DeviceEntry['pairingReach']
  // Absent for a keyed row, which never presented a bearer.
  deviceToken?: string
}
