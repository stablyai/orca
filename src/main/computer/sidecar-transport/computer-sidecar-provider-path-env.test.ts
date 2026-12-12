import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { DESKTOP_SCRIPT_PROVIDER_PATH_ENV } from '../desktop-script/desktop-script-provider-layout'
import { MACOS_COMPUTER_USE_APP_PATH_ENV } from '../macos-native/macos-native-provider-layout'
import { packagedProviderPathEnv } from './computer-sidecar-provider-path-env'

const resources = join('app', 'Resources')

describe('packagedProviderPathEnv', () => {
  it.each([
    ['darwin', { [MACOS_COMPUTER_USE_APP_PATH_ENV]: join(resources, 'Orca Computer Use.app') }],
    [
      'linux',
      { [DESKTOP_SCRIPT_PROVIDER_PATH_ENV]: join(resources, 'computer-use-linux', 'runtime.py') }
    ],
    [
      'win32',
      { [DESKTOP_SCRIPT_PROVIDER_PATH_ENV]: join(resources, 'computer-use-windows', 'runtime.ps1') }
    ],
    ['freebsd', {}]
  ] as const)('returns the packaged provider path for %s', (platform, expected) => {
    expect(packagedProviderPathEnv(resources, platform)).toEqual(expected)
  })
})
