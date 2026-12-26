import {
  SIMULATOR_INSTALL_TIMEOUT_MS,
  SIMULATOR_LAUNCH_TIMEOUT_MS
} from '../../shared/emulator/simulator-app-timeouts'
import { EmulatorError } from './emulator-errors'
import { runSimctl } from './simctl-command'

export async function installSimulatorApp(
  udid: string,
  appPath: string,
  timeoutMs = SIMULATOR_INSTALL_TIMEOUT_MS
): Promise<void> {
  if (!/\.app\/*$/i.test(appPath)) {
    throw new EmulatorError(
      'emulator_unsupported',
      'An iOS simulator installs only a .app bundle built for the simulator.'
    )
  }
  await runSimctl(['install', udid, appPath], timeoutMs)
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
