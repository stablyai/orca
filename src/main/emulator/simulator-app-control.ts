import { runProcess } from '@orca/process-host'
import {
  SIMULATOR_INSTALL_TIMEOUT_MS,
  SIMULATOR_LAUNCH_TIMEOUT_MS
} from '../../shared/emulator/simulator-app-timeouts'
import { EmulatorError } from './emulator-errors'
import { mapSimctlError } from './simctl-simulator-devices'

async function runSimctl(args: readonly string[], timeoutMs: number): Promise<void> {
  const result = await runProcess({
    program: 'xcrun',
    args: ['simctl', ...args],
    timeoutMs
  }).catch((error: Error) => {
    throw mapSimctlError(error)
  })
  // Checked first: whatever simctl printed before it hung is not why it failed.
  if (result.timedOut) {
    throw new EmulatorError(
      'emulator_error',
      `The simulator stopped responding (simctl ${args[0]} timed out). Restart the simulator, then try again.`
    )
  }
  if (result.code !== 0) {
    throw mapSimctlError(new Error(result.stderr.trim() || `simctl ${args[0]} failed.`))
  }
}

export async function installSimulatorApp(udid: string, appPath: string): Promise<void> {
  if (!/\.app\/*$/i.test(appPath)) {
    throw new EmulatorError(
      'emulator_unsupported',
      'An iOS simulator installs only a .app bundle built for the simulator.'
    )
  }
  await runSimctl(['install', udid, appPath], SIMULATOR_INSTALL_TIMEOUT_MS)
}

export async function launchSimulatorApp(
  udid: string,
  bundleId: string,
  activity?: string
): Promise<void> {
  if (activity !== undefined) {
    throw new EmulatorError('emulator_unsupported', '--activity applies only to Android.')
  }
  // simctl would read a leading "-" as one of its options, such as --console, and never return.
  if (!/^[a-z0-9][\w.-]*$/i.test(bundleId)) {
    throw new EmulatorError('emulator_error', `"${bundleId}" is not an app bundle id.`)
  }
  await runSimctl(['launch', udid, bundleId], SIMULATOR_LAUNCH_TIMEOUT_MS)
}
