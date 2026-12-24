import { runProcess } from '@orca/process-host'
import { EmulatorError } from './emulator-errors'
import { emulatorFailureText } from '../../shared/emulator/emulator-failure-copy'

// Xcode 27's Device Hub sets this in every booted simulator; while it is 1 the guest drops serve-sim's touch and keyboard HID.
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

/** `serve-sim repair-input` only acts while the flag is set, but input can stay dead after Device Hub quits and clears it. */
export async function restartSimulatorInputServices(udid: string): Promise<void> {
  const result = await runProcess({
    program: 'xcrun',
    args: ['simctl', 'spawn', udid, 'launchctl', 'kickstart', '-k', 'system/com.apple.backboardd'],
    timeoutMs: 20_000
  })
  if (result.code !== 0) {
    throw new EmulatorError(
      'emulator_error',
      `Could not restart the simulator's input services: ${result.stderr.trim() || `exit code ${result.code}`}`
    )
  }
}
