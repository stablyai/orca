import { describe, expect, it } from 'vitest'
import { androidRotate } from './android-input-commands'
import type { AndroidCommandRunner } from './android-command-runner'

async function writtenRotations(wmSizeStdout: string): Promise<string[]> {
  const written: string[] = []
  const runner: AndroidCommandRunner = async (_binary, args) => {
    const command = args.join(' ')
    if (command.includes('user_rotation')) {
      written.push(args.at(-1) ?? '')
    }
    return { stdout: command.includes('wm size') ? wmSizeStdout : '', stderr: '', code: 0 }
  }
  const sdk = { sdkRoot: null, adb: 'adb', emulator: null }
  for (const orientation of [
    'portrait',
    'landscape_left',
    'portrait_upside_down',
    'landscape_right'
  ]) {
    await androidRotate(runner, sdk, 'emulator-5554', orientation)
  }
  return written
}

describe('androidRotate', () => {
  it('counts user_rotation from the base display orientation', async () => {
    const landscapeNatural = ['3', '0', '1', '2']
    expect(await writtenRotations('Physical size: 1080x2400\n')).toEqual(['0', '1', '2', '3'])
    // DisplayRotation.configure: a landscape panel's portrait is ROTATION_270.
    expect(await writtenRotations('Physical size: 2560x1600\n')).toEqual(landscapeNatural)
    // Android picks the roles from the override, not the physical panel.
    const overridden = 'Physical size: 1080x2400\nOverride size: 2400x1080\n'
    expect(await writtenRotations(overridden)).toEqual(landscapeNatural)
  })
})
