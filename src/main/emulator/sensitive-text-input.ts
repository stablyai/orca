import { EmulatorError } from './emulator-errors'
import type { EmulatorBackend } from './backends/emulator-backend'
import { normalizeSimulatorUdid } from './simctl-simulator-devices'

const CLEAR_FIELD =
  'Part of the text may have been entered, so clear the field before you try again.'

/** Only an exact id: a name can match another device, and the active device can change. */
export async function assertExactRunningDevice(
  backend: Pick<EmulatorBackend, 'listDevices'>,
  device: string | undefined
): Promise<void> {
  const devices = device ? await backend.listDevices() : []
  if (
    !device ||
    !devices.some(
      ({ id, state, backend: deviceBackend }) =>
        state === 'booted' &&
        id === (deviceBackend === 'ios' ? normalizeSimulatorUdid(device) : device)
    )
  ) {
    throw new EmulatorError(
      'emulator_device_not_found',
      'Nothing was typed: --text-stdin needs --device with the exact UDID or serial of a running device. See `orca emulator devices`.'
    )
  }
}

/** Replaces the helper's own words, which could quote the text it was given. */
export function sensitiveTypingFailure(error: unknown): EmulatorError {
  // Orca writes this one itself, before the helper types anything.
  if (error instanceof EmulatorError && error.code === 'emulator_no_active') {
    return error
  }
  return new EmulatorError(
    'emulator_error',
    `The simulator helper could not finish typing. ${CLEAR_FIELD}`
  )
}

export function sensitiveInputBlockedWhileTyping(): EmulatorError {
  return new EmulatorError(
    'emulator_input_blocked',
    `Xcode's Device Hub took over input while Orca was typing. ${CLEAR_FIELD} Quit Device Hub, then attach the simulator again.`
  )
}

export function sensitiveStreamLost(): EmulatorError {
  return new EmulatorError(
    'emulator_no_active',
    `The live stream closed while Orca was typing. ${CLEAR_FIELD} Run \`orca emulator attach\` first.`
  )
}
