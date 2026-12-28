import { afterEach, describe, expect, it } from 'vitest'
import { ghosttyConfigHome } from './discovery'
import { getGhosttyThemeSearchDirs } from './theme-resolution'

const ORIGINAL_ENV = {
  XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME,
  LOCALAPPDATA: process.env.LOCALAPPDATA,
  GHOSTTY_RESOURCES_DIR: process.env.GHOSTTY_RESOURCES_DIR
}

function setEnv(name: keyof typeof ORIGINAL_ENV, value: string | undefined): void {
  if (value === undefined) {
    delete process.env[name]
  } else {
    process.env[name] = value
  }
}

afterEach(() => {
  setEnv('XDG_CONFIG_HOME', ORIGINAL_ENV.XDG_CONFIG_HOME)
  setEnv('LOCALAPPDATA', ORIGINAL_ENV.LOCALAPPDATA)
  setEnv('GHOSTTY_RESOURCES_DIR', ORIGINAL_ENV.GHOSTTY_RESOURCES_DIR)
})

describe('ghosttyConfigHome', () => {
  it('ignores relative or blank XDG_CONFIG_HOME on POSIX and falls back to ~/.config', () => {
    for (const invalid of ['', '   ', '.config', 'relative/config']) {
      setEnv('XDG_CONFIG_HOME', invalid)
      expect(ghosttyConfigHome('/Users/alice', 'darwin'), invalid).toBe('/Users/alice/.config')
      expect(ghosttyConfigHome('/home/alice', 'linux'), invalid).toBe('/home/alice/.config')
    }

    setEnv('XDG_CONFIG_HOME', ' /custom/xdg ')
    expect(ghosttyConfigHome('/home/alice', 'linux')).toBe('/custom/xdg')
  })

  it('ignores relative or blank XDG_CONFIG_HOME and LOCALAPPDATA on Windows', () => {
    setEnv('XDG_CONFIG_HOME', '.config')
    setEnv('LOCALAPPDATA', 'C:\\Users\\alice\\AppData\\Local')
    expect(ghosttyConfigHome('C:\\Users\\alice', 'win32')).toBe('C:\\Users\\alice\\AppData\\Local')

    setEnv('LOCALAPPDATA', 'AppData\\Local')
    expect(ghosttyConfigHome('C:\\Users\\alice', 'win32')).toBe('C:\\Users\\alice')

    setEnv('XDG_CONFIG_HOME', 'D:\\xdg')
    expect(ghosttyConfigHome('C:\\Users\\alice', 'win32')).toBe('D:\\xdg')
  })
})

describe('getGhosttyThemeSearchDirs', () => {
  it('ignores relative or blank GHOSTTY_RESOURCES_DIR instead of shadowing default bundled themes', () => {
    setEnv('XDG_CONFIG_HOME', undefined)
    setEnv('GHOSTTY_RESOURCES_DIR', undefined)
    const defaultDirs = getGhosttyThemeSearchDirs()

    for (const invalid of ['', '   ', 'relative/resources']) {
      setEnv('GHOSTTY_RESOURCES_DIR', invalid)
      expect(getGhosttyThemeSearchDirs(), invalid).toEqual(defaultDirs)
    }

    const customDir = process.platform === 'win32' ? 'D:\\ghostty-resources' : '/opt/ghostty/share'
    const expectedThemeDir =
      process.platform === 'win32' ? 'D:\\ghostty-resources\\themes' : '/opt/ghostty/share/themes'
    setEnv('GHOSTTY_RESOURCES_DIR', ` ${customDir} `)
    expect(getGhosttyThemeSearchDirs()).toContain(expectedThemeDir)
  })
})
