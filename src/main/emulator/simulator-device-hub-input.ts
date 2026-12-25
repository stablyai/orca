import { runProcess } from '@orca/process-host'
import { EmulatorError } from './emulator-errors'
import { emulatorFailureText } from '../../shared/emulator/emulator-failure-copy'

// dtuhidd sets this when it starts, for Device Hub or another CoreDevice client. The guest then disconnects the HID
// services serve-sim uses: any it had not touched yet go dead, and clearing the flag alone does not bring them back.
const DEVICE_HUB_INPUT_KEY = 'com.apple.coredevice.dtuhidd.active'

// Unknown state (older Xcode, shutdown device) counts as clear so the input command reports its own failure.
export async function isDeviceHubInputActive(udid: string): Promise<boolean> {
  try {
    const result = await runProcess({
      program: 'xcrun',
      args: ['simctl', 'spawn', udid, 'notifyutil', '-g', DEVICE_HUB_INPUT_KEY],
      timeoutMs: 5_000
    })
    return result.code === 0 && result.stdout.trim() === `${DEVICE_HUB_INPUT_KEY} 1`
  } catch {
    return false
  }
}

export async function assertSimulatorInputNotShadowedByDeviceHub(udid: string): Promise<void> {
  if (await isDeviceHubInputActive(udid)) {
    throw new EmulatorError('emulator_input_blocked', emulatorFailureText('deviceHubInputBlocked'))
  }
}

/** Not `serve-sim repair-input`: that does nothing once the flag is clear, when input can still be dead. */
export async function restartSimulatorInputServices(udid: string): Promise<void> {
  // In this order: the new backboardd reads the flag as it starts.
  for (const command of [
    ['notifyutil', '-s', DEVICE_HUB_INPUT_KEY, '0'],
    ['launchctl', 'kickstart', '-k', 'system/com.apple.backboardd']
  ]) {
    const result = await runProcess({
      program: 'xcrun',
      args: ['simctl', 'spawn', udid, ...command],
      timeoutMs: 20_000
    })
    if (result.code !== 0) {
      throw new EmulatorError(
        'emulator_error',
        `Could not restart the simulator's input services: ${result.stderr.trim() || `exit code ${result.code}`}`
      )
    }
  }
}
