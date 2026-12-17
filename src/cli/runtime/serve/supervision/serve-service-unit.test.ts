import { describe, expect, it } from 'vitest'
import { renderServeService } from './serve-service-unit'

const PROFILE = 'C:\\Users\\test user\\AppData\\Roaming\\orca'
const input = {
  platform: 'win32',
  homeDir: 'C:\\Users\\test user',
  systemdUnitDir: '',
  command: 'C:\\Program Files\\Orca\\resources\\bin\\orca.exe',
  userDataPath: PROFILE,
  defaultUserDataPath: PROFILE,
  path: '',
  windowsUser: 'HOST\\a&b'
} as const

describe('the Windows serve task', () => {
  it('escapes the user in its XML and quotes the paths its script hands to cmd.exe', () => {
    const spec = renderServeService(input)
    if (spec.manager !== 'schtasks') {
      throw new Error('expected a Task Scheduler task')
    }
    expect(spec.content).toContain('<UserId>HOST\\a&amp;b</UserId>')
    expect(spec.launchScript.content.split('\r\n')).toContain(
      `call "C:\\Program Files\\Orca\\resources\\bin\\orca.exe" serve --supervise --no-pairing > "${PROFILE}\\serve-service\\OrcaServe.log" 2>&1`
    )
  })

  it('refuses a value cmd.exe would read as something else', () => {
    for (const unsafe of [
      { userDataPath: 'C:\\%TEMP%\\orca' },
      { pairingAddress: 'a" & calc' },
      { command: 'C:\\a^b\\orca.exe' }
    ]) {
      expect(() => renderServeService({ ...input, ...unsafe })).toThrow("the Windows task's script")
    }
  })
})
