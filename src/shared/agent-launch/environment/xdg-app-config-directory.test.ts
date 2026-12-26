import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { resolveXdgAppConfigDirectory } from './xdg-app-config-directory'

const isWindows = process.platform === 'win32'
const homeEnvKey = isWindows ? 'USERPROFILE' : 'HOME'
const defaultHome = isWindows ? 'C:\\Users\\alice' : '/home/alice'
const customHome = isWindows ? 'C:\\Users\\bob' : '/home/bob'
const xdg = isWindows ? 'C:\\Users\\alice\\xdg-config' : '/srv/alice/xdg-config'

describe('resolveXdgAppConfigDirectory', () => {
  it('uses an absolute XDG_CONFIG_HOME override', () => {
    expect(
      resolveXdgAppConfigDirectory({ XDG_CONFIG_HOME: `  ${xdg}  ` }, defaultHome, 'opencode')
    ).toBe(join(xdg, 'opencode'))
  })

  it('ignores relative XDG_CONFIG_HOME values and falls back to .config under home', () => {
    expect(
      resolveXdgAppConfigDirectory({ XDG_CONFIG_HOME: 'relative/config' }, defaultHome, 'opencode')
    ).toBe(join(defaultHome, '.config', 'opencode'))
    expect(
      resolveXdgAppConfigDirectory({ XDG_CONFIG_HOME: '.config' }, defaultHome, 'devin')
    ).toBe(join(defaultHome, '.config', 'devin'))
    expect(
      resolveXdgAppConfigDirectory(
        { XDG_CONFIG_HOME: 'relative/config', [homeEnvKey]: customHome },
        defaultHome,
        'muse'
      )
    ).toBe(join(customHome, '.config', 'muse'))
  })

  it('ignores relative or blank HOME/USERPROFILE overrides and falls back to homeDirectory', () => {
    expect(
      resolveXdgAppConfigDirectory({ [homeEnvKey]: 'relative/home' }, defaultHome, 'opencode')
    ).toBe(join(defaultHome, '.config', 'opencode'))
    expect(
      resolveXdgAppConfigDirectory({ [homeEnvKey]: '   ' }, defaultHome, 'devin')
    ).toBe(join(defaultHome, '.config', 'devin'))
  })
})
