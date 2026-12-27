import type { SimulatorDevice } from '../simctl-simulator-devices'
import type { EmulatorDevice } from './emulator-backend'

export function toEmulatorDevice(device: SimulatorDevice): EmulatorDevice {
  return {
    backend: 'ios',
    id: device.udid,
    name: device.name,
    state:
      device.state === 'Booted' ? 'booted' : device.state === 'Booting' ? 'booting' : 'shutdown',
    detail: device.runtime,
    lastUsedAt: device.lastUsedAt,
    availabilityError: device.availabilityError,
    isAvailable: device.isAvailable !== false
  }
}
