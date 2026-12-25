import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { resolveSettingsFilePath } from './settings-file-path'

const home = join('/', 'home', 'ada')
const shared = join(home, '.orca', 'settings.json')

describe('resolveSettingsFilePath', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
  })

  it.each([
    ['linux', join(home, '.config', 'orca')],
    ['darwin', join(home, 'Library', 'Application Support', 'Orca')],
    ['win32', join(home, 'AppData', 'Roaming', 'orca')]
  ] as const)('shares one file only with the installed app on %s', (platform, installed) => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue(platform)
    vi.stubEnv('XDG_CONFIG_HOME', '')
    vi.stubEnv('APPDATA', join(home, 'AppData', 'Roaming'))

    expect(resolveSettingsFilePath(installed, undefined, home)).toBe(shared)
    expect(resolveSettingsFilePath(join(home, '.orca'), undefined, home)).toBe(shared)
    // A dev build must never edit the user's own settings.
    expect(resolveSettingsFilePath(`${installed}-dev`, undefined, home)).toBe(
      join(`${installed}-dev`, 'settings.json')
    )
    // Profiles keep separate settings, so a second one must not take over the first one's file.
    expect(resolveSettingsFilePath(installed, 'work', home)).toBe(
      join(installed, 'profiles', 'work', 'settings.json')
    )
  })
})
