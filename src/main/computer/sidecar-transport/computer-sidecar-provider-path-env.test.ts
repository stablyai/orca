import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { DESKTOP_SCRIPT_PROVIDER_PATH_ENV } from '../desktop-script/desktop-script-provider-layout'
import { packagedProviderPathEnv } from './computer-sidecar-provider-path-env'

const resources = join('app', 'Resources')

describe('packagedProviderPathEnv', () => {
  it.each([
    [
      'linux',
      { [DESKTOP_SCRIPT_PROVIDER_PATH_ENV]: join(resources, 'computer-use-linux', 'runtime.py') }
    ],
    [
      'win32',
      { [DESKTOP_SCRIPT_PROVIDER_PATH_ENV]: join(resources, 'computer-use-windows', 'runtime.ps1') }
    ],
    ['darwin', {}],
    ['freebsd', {}]
  ] as const)('returns the packaged provider path for %s', (platform, expected) => {
    expect(packagedProviderPathEnv(resources, platform)).toEqual(expected)
  })
})
