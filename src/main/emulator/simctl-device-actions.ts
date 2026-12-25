import { emulatorFailureText } from '../../shared/emulator/emulator-failure-copy'
import { withEmulatorCaptureFile } from './emulator-capture-file'
import { EmulatorError } from './emulator-errors'
import { runSimctl } from './simctl-command'

const NO_APP_FOR_URL = 'code=-10814'

export async function shakeSimulator(udid: string): Promise<void> {
  await runSimctl(['notify_post', udid, 'com.apple.UIKit.SimulatorShake'], 15_000)
}

export async function openSimulatorUrl(udid: string, link: string): Promise<void> {
  try {
    await runSimctl(['openurl', udid, link])
  } catch (error) {
    if (error instanceof Error && error.message.includes(NO_APP_FOR_URL)) {
      throw new EmulatorError('emulator_url_unhandled', emulatorFailureText('noAppForUrl'))
    }
    throw error
  }
}

export function captureSimulatorScreenshot(udid: string): Promise<Buffer> {
  return withEmulatorCaptureFile('png', async (path) => {
    await runSimctl(['io', udid, 'screenshot', '--type=png', path])
  })
}
