import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  detectInstalledBrowserByFamily,
  detectInstalledBrowsers,
  selectBrowserProfile
} from './browser-cookie-detection'

let sandbox: string

function writeLocalState(root: string, payload: unknown): void {
  mkdirSync(root, { recursive: true })
  writeFileSync(join(root, 'Local State'), JSON.stringify(payload))
}

function createChromiumProfile(
  root: string,
  directory: string,
  files: { cookies?: boolean; legacyCookies?: boolean } = { cookies: true }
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
}

beforeEach(() => {
  sandbox = realpathSync.native(mkdtempSync(join(tmpdir(), 'orca-ego-detect-')))
  vi.stubEnv('HOME', sandbox)
  vi.stubEnv('APPDATA', join(sandbox, 'AppData'))
  vi.stubEnv('LOCALAPPDATA', join(sandbox, 'LocalAppData'))
  vi.stubEnv('XDG_CONFIG_HOME', join(sandbox, '.config'))
})

afterEach(() => {
  vi.unstubAllEnvs()
  rmSync(sandbox, { recursive: true, force: true })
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
