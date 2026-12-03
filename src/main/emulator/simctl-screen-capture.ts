import { runProcess } from '@orca/process-host'
import { join } from 'node:path'
import { EmulatorError } from './emulator-errors'
import { readCaptureFile, withCaptureTempDir } from './emulator-screen-capture'

export async function captureSimulatorScreenshot(udid: string): Promise<Buffer> {
  return withCaptureTempDir(async (dir) => {
    const path = join(dir, 'screenshot.png')
    const result = await runProcess({
      program: 'xcrun',
      args: ['simctl', 'io', udid, 'screenshot', '--type=png', path],
      timeoutMs: 30_000
    })
    if (result.code !== 0) {
      throw new EmulatorError(
        'emulator_error',
        `simctl screenshot failed: ${result.stderr.trim() || `exit ${result.code}`}`
      )
    }
    return readCaptureFile(path, 'simctl screenshot')
  })
}
