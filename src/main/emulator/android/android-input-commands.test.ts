import { describe, expect, it } from 'vitest'
import { androidRotate, androidTypeText } from './android-input-commands'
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

  it('still rotates when the wm size probe fails', async () => {
    const written: string[] = []
    const runner: AndroidCommandRunner = async (_binary, args) => {
      const command = args.join(' ')
      if (command.includes('wm size')) {
        return { stdout: '', stderr: 'error: device offline', code: 1 }
      }
      if (command.includes('user_rotation')) {
        written.push(args.at(-1) ?? '')
      }
      return { stdout: '', stderr: '', code: 0 }
    }
    const sdk = { sdkRoot: null, adb: 'adb', emulator: null }
    await androidRotate(runner, sdk, 'emulator-5554', 'landscape_left')
    expect(written).toEqual(['1'])
  })

  it('fails when rotation cannot be unlocked', async () => {
    const runner: AndroidCommandRunner = async (_binary, args) => ({
      stdout: '',
      stderr: args.join(' ').includes('wm size') ? '' : 'error: device offline',
      code: args.join(' ').includes('wm size') ? 0 : 1
    })
    const sdk = { sdkRoot: null, adb: 'adb', emulator: null }
    await expect(androidRotate(runner, sdk, 'emulator-5554', 'landscape_left')).rejects.toThrow()
  })
})

async function typedArgs(text: string): Promise<string[][]> {
  const calls: string[][] = []
  await androidTypeText(
    async (_binary, args) => {
      calls.push([...args])
      return { stdout: '', stderr: '', code: 0 }
    },
    { sdkRoot: null, adb: 'adb', emulator: null },
    'emulator-5554',
    text
  )
  return calls
}

describe('androidTypeText', () => {
  it('sends text without a typed %s in one call with spaces as %s', async () => {
    expect(await typedArgs("it's hello world")).toEqual([
      ['-s', 'emulator-5554', 'shell', 'input', 'text', "'it'\\''s%shello%sworld'"]
    ])
  })

  it('splits a typed %s across calls so the device keeps it literal', async () => {
    expect(await typedArgs('discount 50%sale')).toEqual([
      ['-s', 'emulator-5554', 'shell', 'input', 'text', "'discount%s50%'"],
      ['-s', 'emulator-5554', 'shell', 'input', 'text', "'sale'"]
    ])
  })
})
