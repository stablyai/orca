import { tmpdir } from 'node:os'
import { join, posix } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { buildSkillDiscoverySources } from './skill-discovery-sources'

describe('Muse skill discovery', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('honors XDG_CONFIG_HOME on this host but not for another host path adapter', () => {
    const configHome = join(tmpdir(), 'relocated-xdg-config')
    vi.stubEnv('XDG_CONFIG_HOME', configHome)
    const museRootPath = (args: Parameters<typeof buildSkillDiscoverySources>[0]) =>
      buildSkillDiscoverySources(args).find((source) => source.id === 'home-muse')?.path
    expect(museRootPath({ includeCwd: false })).toBe(join(configHome, 'muse', 'skills'))
    expect(museRootPath({ homeDir: '/home/u', includeCwd: false, pathApi: posix })).toBe(
      '/home/u/.config/muse/skills'
    )
  })
})
