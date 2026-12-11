import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { detectInstalledBrowserByFamily } from './browser-cookie-detection'
import { discoverChromiumProfiles } from './browser-cookie-source-profiles'

let sandbox: string

function chromeRoot(): string {
  if (process.platform === 'darwin') {
    return join(sandbox, 'Library', 'Application Support', 'Google', 'Chrome')
  }
  if (process.platform === 'win32') {
    return join(sandbox, 'LocalAppData', 'Google', 'Chrome', 'User Data')
  }
  return join(sandbox, '.config', 'google-chrome')
}

function writeLocalState(root: string, payload: unknown): void {
  mkdirSync(root, { recursive: true })
  writeFileSync(join(root, 'Local State'), JSON.stringify(payload))
}

function createChromiumProfile(
  root: string,
  directory: string,
  files: { cookies?: boolean; loginData?: boolean } = { cookies: true }
): void {
  const dir = join(root, directory)
  mkdirSync(dir, { recursive: true })
  if (files.cookies) {
    mkdirSync(join(dir, 'Network'), { recursive: true })
    writeFileSync(join(dir, 'Network', 'Cookies'), '')
  }
  if (files.loginData) {
    writeFileSync(join(dir, 'Login Data'), '')
  }
}

beforeEach(() => {
  sandbox = realpathSync.native(mkdtempSync(join(tmpdir(), 'orca-chrome-detect-')))
  vi.stubEnv('HOME', sandbox)
  vi.stubEnv('LOCALAPPDATA', join(sandbox, 'LocalAppData'))
  vi.stubEnv('XDG_CONFIG_HOME', join(sandbox, '.config'))
})

afterEach(() => {
  vi.unstubAllEnvs()
  rmSync(sandbox, { recursive: true, force: true })
})

describe('discoverChromiumProfiles', () => {
  it('extracts deduplicated safe preferredDirectories from last_used and last_active_profiles while preserving profile order', () => {
    const root = chromeRoot()
    writeLocalState(root, {
      profile: {
        info_cache: {
          Default: { name: 'Person 1' },
          'Profile 1': { name: 'stably.dev', user_name: 'jinjing@stably.ai' },
          'Profile 2': { name: 'Personal', user_name: 'personal@example.com' }
        },
        last_used: 'Profile 2',
        last_active_profiles: ['Profile 2', '../evil', 'Profile 1', '', 42]
      }
    })

    const discovered = discoverChromiumProfiles(root)

    expect(discovered.profiles.map((p) => p.directory)).toEqual([
      'Default',
      'Profile 1',
      'Profile 2'
    ])
    expect(discovered.preferredDirectories).toEqual(['Profile 2', 'Profile 1'])
  })
})

describe('detectInstalledBrowserByFamily (Chromium)', () => {
  it('selects last_used over Default without reordering profiles', async () => {
    const root = chromeRoot()
    writeLocalState(root, {
      profile: {
        info_cache: {
          Default: { name: 'Person 1' },
          'Profile 1': { name: 'stably.dev', user_name: 'jinjing@stably.ai' }
        },
        last_used: 'Profile 1'
      }
    })
    createChromiumProfile(root, 'Default', { cookies: true })
    createChromiumProfile(root, 'Profile 1', { cookies: true })

    const detected = await detectInstalledBrowserByFamily('chrome')

    expect(detected?.selectedProfile).toBe('Profile 1')
    expect(detected?.profiles.map((p) => p.directory)).toEqual(['Default', 'Profile 1'])
  })

  it('falls back from missing or cookie-less last_used to last_active_profiles and respects requireCookies=false', async () => {
    const root = chromeRoot()
    writeLocalState(root, {
      profile: {
        info_cache: {
          Default: { name: 'Person 1' },
          'Profile 1': { name: 'No Cookies', user_name: 'a@stably.ai' },
          'Profile 2': { name: 'Active', user_name: 'b@stably.ai' }
        },
        last_used: 'Profile 1',
        last_active_profiles: ['Guest Profile', 'Profile 2']
      }
    })
    createChromiumProfile(root, 'Default', { cookies: true })
    createChromiumProfile(root, 'Profile 1', { cookies: false, loginData: true })
    createChromiumProfile(root, 'Profile 2', { cookies: true })

    const withCookiesRequired = await detectInstalledBrowserByFamily('chrome')
    expect(withCookiesRequired?.selectedProfile).toBe('Profile 2')

    const rootNoCookies = chromeRoot()
    writeLocalState(rootNoCookies, {
      profile: {
        info_cache: {
          Default: { name: 'Person 1' },
          'Profile 1': { name: 'Passwords Only', user_name: 'a@stably.ai' }
        },
        last_used: 'Profile 1'
      }
    })
    rmSync(join(rootNoCookies, 'Default', 'Network'), { recursive: true, force: true })
    rmSync(join(rootNoCookies, 'Profile 2'), { recursive: true, force: true })
    createChromiumProfile(rootNoCookies, 'Default', { cookies: false, loginData: true })
    createChromiumProfile(rootNoCookies, 'Profile 1', { cookies: false, loginData: true })

    const withoutCookiesRequired = await detectInstalledBrowserByFamily('chrome', {
      requireCookies: false
    })
    expect(withoutCookiesRequired?.selectedProfile).toBe('Profile 1')
  })
})
