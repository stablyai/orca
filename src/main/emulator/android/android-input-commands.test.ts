import { describe, expect, it } from 'vitest'
import { androidRotate, androidTypeText } from './android-input-commands'

async function writtenRotations(wmSizeStdout: string): Promise<string[]> {
  const written: string[] = []
  for (const orientation of [
    'portrait',
    'landscape_left',
    'portrait_upside_down',
    'landscape_right'
  ]) {
    await androidRotate(
      async (_binary, args) => {
        if (args.includes('user_rotation')) {
          written.push(args.at(-1) ?? '')
        }
        return { stdout: args.includes('wm') ? wmSizeStdout : '', stderr: '', code: 0 }
      },
      { sdkRoot: null, adb: 'adb', emulator: null },
      'emulator-5554',
      orientation
    )
  }
  return written
}

describe('androidRotate', () => {
  it("counts user_rotation from the panel's natural orientation", async () => {
    expect(await writtenRotations('Physical size: 1080x2400\n')).toEqual(['0', '1', '2', '3'])
    expect(await writtenRotations('Physical size: 2560x1600\n')).toEqual(['3', '0', '1', '2'])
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
  it('splits a typed %s across calls so the device keeps it literal', async () => {
    expect(await typedArgs('discount 50%sale')).toEqual([
      ['-s', 'emulator-5554', 'shell', 'input', 'text', "'discount%s50%'"],
      ['-s', 'emulator-5554', 'shell', 'input', 'text', "'sale'"]
    ])
  })
})
