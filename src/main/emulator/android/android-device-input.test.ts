import { afterEach, expect, it, vi } from 'vitest'
import { scrcpyVideoRegistry } from '../scrcpy-video-registry'
import { AndroidDeviceInput } from './android-device-input'

afterEach(() => vi.restoreAllMocks())

it.each([
  ['no stream', null, 'hunter2', 'emulator_no_active'],
  ['a dead stream', () => false, 'hunter2', 'emulator_no_active'],
  ['text that needs the clipboard', () => true, 'pässword', 'emulator_unsupported']
])('never hands a secret to adb or the clipboard with %s', async (_name, send, text, code) => {
  const adbCalls: (readonly string[])[] = []
  const sent: Buffer[] = []
  vi.spyOn(scrcpyVideoRegistry, 'control').mockReturnValue(
    send && {
      videoSize: () => null,
      sendControl: (message) => {
        sent.push(message)
        return send()
      }
    }
  )
  const input = new AndroidDeviceInput({
    runner: async (_program, args) => {
      adbCalls.push(args)
      return { code: 0, stdout: '', stderr: '' }
    },
    sdk: () => ({ sdkRoot: null, adb: 'adb', emulator: null }),
    resolveSerial: async (id) => id,
    sleep: async () => {}
  })
  await expect(input.type('emulator-5554', text, false, true)).rejects.toMatchObject({ code })
  expect(adbCalls).toEqual([])
  // Type 9 is SET_CLIPBOARD.
  expect(sent.filter((message) => message[0] === 9)).toEqual([])
})

it('never lets a secret join a clipboard paste that is still waiting', async () => {
  const sent: Buffer[] = []
  vi.spyOn(scrcpyVideoRegistry, 'control').mockReturnValue({
    videoSize: () => null,
    sendControl: (message) => {
      sent.push(message)
      return true
    }
  })
  const input = new AndroidDeviceInput({
    runner: async () => ({ code: 0, stdout: '', stderr: '' }),
    sdk: () => ({ sdkRoot: null, adb: 'adb', emulator: null }),
    resolveSerial: async (id) => id,
    sleep: async () => {}
  })
  await input.type('emulator-5554', 'é')
  await Promise.all([
    input.type('emulator-5554', 'è'),
    input.type('emulator-5554', 'hunter2', false, true)
  ])
  const carrying = sent.filter((message) => message.includes('hunter2'))
  // Type 1 is INJECT_TEXT.
  expect(carrying.map((message) => message[0])).toEqual([1])
})
