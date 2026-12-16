import { EmulatorError } from '../emulator-errors'
import type { SimulatorDevice } from '../simctl-simulator-devices'
import type { EmulatorDevice } from './emulator-backend'

const MISSING_FRAMEBUFFER_RE = /No framebuffer display descriptor found/i

export function isMissingFramebufferError(error: unknown): error is EmulatorError {
  return (
    error instanceof EmulatorError &&
    error.code === 'emulator_error' &&
    MISSING_FRAMEBUFFER_RE.test(error.message)
  )
}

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
