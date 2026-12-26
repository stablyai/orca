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
    const args = ['io', udid, 'screenshot', '--type=png']
    try {
      await runSimctl([...args, path])
    } catch (error) {
      if (!(error instanceof EmulatorError) || !error.message.includes('(primary-1)')) {
        throw error
      }
      const display = await duoScreenshotDisplay(udid).catch(() => undefined)
      if (!display) {
        throw error
      }
      await runSimctl([...args, `--display=${display}`, path])
    }
  })
}

// Xcode keeps calling the cover "primary" even when unfolded. Follow SpringBoard's
// latest panel selection, as serve-sim does when starting the live view.
async function duoScreenshotDisplay(udid: string): Promise<string | undefined> {
  const predicate =
    'process == "SpringBoard" AND category == "DisplayContentMode" AND (eventMessage CONTAINS ".cover:pri" OR eventMessage CONTAINS ".inner:pri")'
  const log = await runSimctl([
    'spawn',
    udid,
    'log',
    'show',
    '--last',
    'boot',
    '--style',
    'compact',
    '--predicate',
    predicate
  ])
  const panel = log.match(/\.(?:cover|inner):pri\b/g)?.at(-1)
  if (panel) {
    return panel === '.inner:pri' ? 'primary-1' : 'primary'
  }
  return undefined
}
