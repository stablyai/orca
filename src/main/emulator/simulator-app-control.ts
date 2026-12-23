import { runProcess } from '@orca/process-host'
import {
  SIMULATOR_INSTALL_TIMEOUT_MS,
  SIMULATOR_LAUNCH_TIMEOUT_MS
} from '../../shared/emulator/simulator-app-timeouts'
import { EmulatorError } from './emulator-errors'
import { mapSimctlError } from './simctl-simulator-devices'

async function simctl(args: string[], timeoutMs: number): Promise<void> {
  const program = 'xcrun'
  const result = await runProcess({ program, args: ['simctl', ...args], timeoutMs }).catch(
    (error) => {
      throw mapSimctlError(error)
    }
  )
  if (result.timedOut || result.code !== 0) {
    throw mapSimctlError(
      new Error(result.stderr.trim() || `simctl ${args[0]} failed or timed out.`)
    )
  }
}

export async function installSimulatorApp(udid: string, appPath: string): Promise<void> {
  if (!/\.app\/*$/i.test(appPath)) {
    throw new EmulatorError(
      'emulator_unsupported',
      'An iOS simulator installs only a .app bundle built for the simulator.'
    )
  }
  await simctl(['install', udid, appPath], SIMULATOR_INSTALL_TIMEOUT_MS)
}

export async function launchSimulatorApp(
  udid: string,
  bundleId: string,
  activity?: string
): Promise<void> {
  if (activity !== undefined) {
    throw new EmulatorError('emulator_unsupported', '--activity applies only to Android.')
  }
  await simctl(['launch', udid, bundleId], SIMULATOR_LAUNCH_TIMEOUT_MS)
}
