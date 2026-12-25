import { describe, expect, it } from 'vitest'
import { EMULATOR_KEY_NAMES } from '../../../shared/emulator/emulator-key-name'
import { androidTypeText } from './android-input-commands'
import { androidButtonKeycode, androidButtonNameForKey } from './android-input-mapping'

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

describe('androidButtonNameForKey', () => {
  it('maps every canonical emulator key to a valid Android keycode', () => {
    for (const key of EMULATOR_KEY_NAMES) {
      expect(androidButtonKeycode(androidButtonNameForKey(key)), key).toBeGreaterThan(0)
    }
  })
})
