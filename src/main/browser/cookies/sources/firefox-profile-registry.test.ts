import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { selectBrowserProfile } from './browser-cookie-detection'
import { detectFirefox, discoverFirefoxProfiles } from './browser-cookie-source-profiles'
import { firefoxCustomProfileId } from './firefox-profile-registry'

let sandbox: string

/** The folder holding profiles.ini for this host, with HOME/APPDATA pointed into the sandbox. */
function firefoxDir(): string {
  if (process.platform === 'win32') {
    return join(sandbox, 'AppData', 'Mozilla', 'Firefox')
  }
  if (process.platform === 'darwin') {
    return join(sandbox, 'Library', 'Application Support', 'Firefox')
  }
  return join(sandbox, '.mozilla', 'firefox')
}

function profilesRoot(): string {
  return process.platform === 'linux' ? firefoxDir() : join(firefoxDir(), 'Profiles')
}

function makeProfile(folder: string): string {
  mkdirSync(folder, { recursive: true })
  writeFileSync(join(folder, 'cookies.sqlite'), '')
  return folder
}

function writeProfilesIni(sections: string[]): void {
  mkdirSync(firefoxDir(), { recursive: true })
  writeFileSync(
    join(firefoxDir(), 'profiles.ini'),
    `[General]\r\nStartWithLastProfile=1\r\n\r\n${sections.join('\r\n')}`
  )
}

beforeEach(() => {
  sandbox = mkdtempSync(join(tmpdir(), 'orca-firefox-'))
  vi.stubEnv('HOME', sandbox)
  vi.stubEnv('APPDATA', join(sandbox, 'AppData'))
})

afterEach(() => {
  vi.unstubAllEnvs()
  rmSync(sandbox, { recursive: true, force: true })
})

describe('Firefox profiles registered in profiles.ini', () => {
  it('finds a profile Firefox keeps in a folder of its own choosing', () => {
    const custom = makeProfile(join(sandbox, 'Work Firefox'))
    mkdirSync(profilesRoot(), { recursive: true })
    writeProfilesIni([`[Profile0]\r\nName=Work\r\nIsRelative=0\r\nPath=${custom}\r\nDefault=1\r\n`])

    const detected = detectFirefox()

    expect(detected?.cookiesPath).toBe(join(custom, 'cookies.sqlite'))
    expect(detected?.profiles).toEqual([{ name: 'Work', directory: detected?.selectedProfile }])
    expect(detected?.selectedProfile).toMatch(/^custom-[0-9a-f]{16}$/)
  })

  it('lists normal and custom profiles once each and selects the custom one by its id', () => {
    makeProfile(join(profilesRoot(), 'abc.default-release'))
    const custom = makeProfile(join(sandbox, 'elsewhere', 'Personal'))
    const relativePath =
      process.platform === 'linux' ? 'abc.default-release' : 'Profiles/abc.default-release'
    writeProfilesIni([
      `[Profile0]\r\nName=default-release\r\nIsRelative=1\r\nPath=${relativePath}\r\n`,
      `[Profile1]\r\nName=Personal\r\nIsRelative=0\r\nPath=${custom}\r\n`
    ])

    const profiles = discoverFirefoxProfiles()
    expect(profiles.map((profile) => profile.name)).toEqual(['default-release', 'Personal'])

    const detected = detectFirefox()
    expect(detected?.selectedProfile).toBe('abc.default-release')
    const selected = detected ? selectBrowserProfile(detected, profiles[1].directory) : null
    expect(selected?.cookiesPath).toBe(join(custom, 'cookies.sqlite'))
  })

  it('refuses an id that names no registered profile', () => {
    makeProfile(join(profilesRoot(), 'abc.default-release'))
    writeProfilesIni([])
    const detected = detectFirefox()
    expect(detected && selectBrowserProfile(detected, 'custom-0000000000000000')).toBeNull()
  })

  it('keeps one folder per id when a Profiles folder already has a custom profile id as its name', () => {
    const custom = makeProfile(join(sandbox, 'Work Firefox'))
    const rootFolder = makeProfile(join(profilesRoot(), firefoxCustomProfileId(custom)))
    writeProfilesIni([`[Profile0]\r\nName=Work\r\nIsRelative=0\r\nPath=${custom}\r\n`])

    const detected = detectFirefox()
    expect(discoverFirefoxProfiles()).toHaveLength(1)
    const selected = detected
      ? selectBrowserProfile(detected, firefoxCustomProfileId(custom))
      : null
    expect(selected?.cookiesPath).toBe(join(rootFolder, 'cookies.sqlite'))
  })
})
