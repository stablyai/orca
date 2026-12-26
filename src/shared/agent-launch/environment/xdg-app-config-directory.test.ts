import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { resolveXdgAppConfigDirectory } from './xdg-app-config-directory'

describe('resolveXdgAppConfigDirectory', () => {
  const home = join('/', 'home', 'alice')

  it('ignores a relative XDG_CONFIG_HOME', () => {
    expect(
      resolveXdgAppConfigDirectory({ XDG_CONFIG_HOME: 'relative/config' }, home, 'opencode')
    ).toBe(join(home, '.config', 'opencode'))
    expect(resolveXdgAppConfigDirectory({ XDG_CONFIG_HOME: '.config' }, home, 'opencode')).toBe(
      join(home, '.config', 'opencode')
    )
  })

  it('ignores a relative or blank home override', () => {
    const relative = { HOME: 'relative/home', USERPROFILE: 'relative/home' }
    expect(resolveXdgAppConfigDirectory(relative, home, 'devin')).toBe(
      join(home, '.config', 'devin')
    )
    const blank = { HOME: '   ', USERPROFILE: '   ' }
    expect(resolveXdgAppConfigDirectory(blank, home, 'devin')).toBe(
      join(home, '.config', 'devin')
    )
  })

  it('honours absolute overrides', () => {
    const configHome = join('/', 'xdg', 'config')
    expect(resolveXdgAppConfigDirectory({ XDG_CONFIG_HOME: configHome }, home, 'muse')).toBe(
      join(configHome, 'muse')
    )
    const otherHome = join('/', 'home', 'bob')
    const env = { HOME: otherHome, USERPROFILE: otherHome }
    expect(resolveXdgAppConfigDirectory(env, home, 'muse')).toBe(
      join(otherHome, '.config', 'muse')
    )
  })
})
