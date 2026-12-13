import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  detectInstalledBrowserByFamily,
  detectInstalledBrowsers,
  selectBrowserProfile
} from './browser-cookie-detection'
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
  files: { cookies?: boolean; legacyCookies?: boolean; loginData?: boolean } = { cookies: true }
): void {
  const dir = join(root, directory)
  mkdirSync(dir, { recursive: true })
  if (files.cookies) {
    mkdirSync(join(dir, 'Network'), { recursive: true })
    writeFileSync(join(dir, 'Network', 'Cookies'), '')
  }
  if (files.legacyCookies) {
    writeFileSync(join(dir, 'Cookies'), '')
  }
  if (files.loginData) {
    writeFileSync(join(dir, 'Login Data'), '')
  }
}

beforeEach(() => {
  sandbox = realpathSync.native(mkdtempSync(join(tmpdir(), 'orca-chrome-detect-')))
  vi.stubEnv('HOME', sandbox)
  vi.stubEnv('APPDATA', join(sandbox, 'AppData'))
  vi.stubEnv('LOCALAPPDATA', join(sandbox, 'LocalAppData'))
  vi.stubEnv('XDG_CONFIG_HOME', join(sandbox, '.config'))
})

afterEach(() => {
  vi.unstubAllEnvs()
  rmSync(sandbox, { recursive: true, force: true })
})

describe('discoverChromiumProfiles', () => {
  it('filters unsafe or non-string recency entries and deduplicates preferredDirectories', () => {
    const root = chromeRoot()
    writeLocalState(root, {
      profile: {
        info_cache: {
          Default: { name: 'Person 1' },
          'Profile 1': { name: 'Work', user_name: 'alex@example.com' },
          'Profile 2': { name: 'Personal', user_name: 'sam@example.org' }
        },
        last_used: 'Profile 2',
        last_active_profiles: ['Profile 2', '../evil', 'Profile 1', '', 42]
      }
    })

    const discovered = discoverChromiumProfiles(root)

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
          'Profile 1': { name: 'Work', user_name: 'alex@example.com' }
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
          'Profile 1': { name: 'Work', user_name: 'alex@example.com' },
          'Profile 2': { name: 'Personal', user_name: 'sam@example.org' }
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
          'Profile 1': { name: 'Work', user_name: 'alex@example.com' }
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

describe('Ego Lite detection', () => {
  const realPlatform = process.platform

  afterEach(() => {
    Object.defineProperty(process, 'platform', { value: realPlatform, configurable: true })
  })

  it('detects macOS profiles from Local State, resolves legacy Cookies, and switches profiles', async () => {
    Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true })
    const egoMacRoot = join(sandbox, 'Library', 'Application Support', 'Citro Labs', 'ego lite')
    writeLocalState(egoMacRoot, {
      profile: {
        info_cache: {
          Default: { name: 'Personal' },
          'Profile 1': { name: 'Work' }
        }
      }
    })
    createChromiumProfile(egoMacRoot, 'Default', { cookies: true })
    createChromiumProfile(egoMacRoot, 'Profile 1', { legacyCookies: true })

    const detected = await detectInstalledBrowsers()
    const ego = detected.find((browser) => browser.family === 'ego-lite')

    expect(ego).toMatchObject({
      family: 'ego-lite',
      label: 'Ego Lite',
      keychainService: 'ego safe storage',
      keychainAccount: 'ego',
      selectedProfile: 'Default',
      cookiesPath: join(egoMacRoot, 'Default', 'Network', 'Cookies')
    })
    expect(ego?.profiles).toEqual([
      { name: 'Personal', directory: 'Default' },
      { name: 'Work', directory: 'Profile 1' }
    ])

    const switched = await selectBrowserProfile(ego!, 'Profile 1')
    expect(switched?.selectedProfile).toBe('Profile 1')
    expect(switched?.cookiesPath).toBe(join(egoMacRoot, 'Profile 1', 'Cookies'))
  })

  it('requires User Data on Windows and ignores the macOS root layout', async () => {
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
    const macLayoutOnWin = join(sandbox, 'LocalAppData', 'Citro Labs', 'ego lite')
    writeLocalState(macLayoutOnWin, {
      profile: { info_cache: { Default: { name: 'Default' } } }
    })
    createChromiumProfile(macLayoutOnWin, 'Default', { cookies: true })

    expect(await detectInstalledBrowserByFamily('ego-lite')).toBeNull()

    const egoWinRoot = join(macLayoutOnWin, 'User Data')
    writeLocalState(egoWinRoot, {
      profile: { info_cache: { Default: { name: 'Default' } } }
    })
    createChromiumProfile(egoWinRoot, 'Default', { cookies: true })

    const detected = await detectInstalledBrowserByFamily('ego-lite')
    expect(detected).toMatchObject({
      family: 'ego-lite',
      label: 'Ego Lite',
      cookiesPath: join(egoWinRoot, 'Default', 'Network', 'Cookies')
    })
  })

  it('does not detect Ego Lite on Linux', async () => {
    Object.defineProperty(process, 'platform', { value: 'linux', configurable: true })
    const chromeLinuxRoot = join(sandbox, '.config', 'google-chrome')
    writeLocalState(chromeLinuxRoot, {
      profile: { info_cache: { Default: { name: 'Default' } } }
    })
    createChromiumProfile(chromeLinuxRoot, 'Default', { cookies: true })
    createChromiumProfile(join(sandbox, '.config', 'ego-lite'), 'Default', { cookies: true })
    createChromiumProfile(join(sandbox, '.config', 'Citro Labs', 'ego lite'), 'Default', {
      cookies: true
    })

    const detected = await detectInstalledBrowsers()
    expect(detected.some((browser) => browser.family === 'chrome')).toBe(true)
    expect(detected.find((browser) => browser.family === 'ego-lite')).toBeUndefined()
  })
})
