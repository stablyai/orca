import { describe, expect, it } from 'vitest'
import type { AndroidCommandResult } from './android-command-runner'
import { openAndroidUrl } from './android-open-url'

async function open(link: string, result: Partial<AndroidCommandResult> = {}): Promise<string[]> {
  let sent: string[] = []
  await openAndroidUrl(
    async (_binary, args) => {
      sent = [...args]
      return { stdout: '', stderr: '', code: 0, ...result }
    },
    { sdkRoot: null, adb: 'adb', emulator: null },
    'emulator-5554',
    link
  )
  return sent
}

describe('openAndroidUrl', () => {
  it('keeps shell syntax in a link inside one quoted word on the device', async () => {
    expect(await open("myapp://a?b=1&c=$(reboot)`id`;rm'|x")).toEqual([
      '-s',
      'emulator-5554',
      'shell',
      'am',
      'start',
      '-a',
      'android.intent.action.VIEW',
      '-d',
      "'myapp://a?b=1&c=$(reboot)`id`;rm'\\''|x'"
    ])
  })

  it('reports a link no app handles even when am exits 0', async () => {
    const stderr =
      'Error: Activity not started, unable to resolve Intent { act=android.intent.action.VIEW }'
    await expect(open('nosuchapp://x', { stderr })).rejects.toMatchObject({
      code: 'emulator_url_unhandled'
    })
  })
})
