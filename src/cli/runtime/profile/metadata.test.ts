import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { getPlatformUserDataPath } from './metadata'

afterEach(() => vi.unstubAllEnvs())

it('resolves the Kairo production profile on every platform', () => {
  vi.stubEnv('XDG_CONFIG_HOME', '/home/ada/.config')
  expect(getPlatformUserDataPath('linux', '/home/ada')).toBe('/home/ada/.config/Kairo')

  vi.stubEnv('XDG_CONFIG_HOME', '')
  expect(getPlatformUserDataPath('linux', '/home/ada')).toBe('/home/ada/.config/Kairo')

  expect(getPlatformUserDataPath('darwin', '/Users/ada')).toBe(
    '/Users/ada/Library/Application Support/Kairo'
  )

  vi.stubEnv('APPDATA', 'C:\\Users\\ada\\AppData\\Roaming')
  expect(getPlatformUserDataPath('win32', 'C:\\Users\\ada')).toBe(
    join('C:\\Users\\ada\\AppData\\Roaming', 'Kairo')
  )
})
