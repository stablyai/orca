import { tmpdir } from 'node:os'
import { join, posix } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { buildSkillDiscoverySources } from './skill-discovery-sources'

describe('OpenCode skill discovery', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('honors XDG_CONFIG_HOME on this host but not for another host path adapter', () => {
    const configHome = join(tmpdir(), 'relocated-xdg-config')
    vi.stubEnv('XDG_CONFIG_HOME', configHome)
    const openCodeRootPath = (args: Parameters<typeof buildSkillDiscoverySources>[0]) =>
      buildSkillDiscoverySources(args).find((source) => source.id === 'home-opencode')?.path
    expect(openCodeRootPath({ includeCwd: false })).toBe(join(configHome, 'opencode', 'skills'))
    expect(openCodeRootPath({ homeDir: '/home/u', includeCwd: false, pathApi: posix })).toBe(
      '/home/u/.config/opencode/skills'
    )
  })

  it("uses the caller's homeDir over HOME when XDG_CONFIG_HOME is unset", () => {
    const homeDir = join(tmpdir(), 'caller-home')
    vi.stubEnv('XDG_CONFIG_HOME', '')
    vi.stubEnv('HOME', join(tmpdir(), 'process-home'))
    vi.stubEnv('USERPROFILE', join(tmpdir(), 'process-home'))
    const root = buildSkillDiscoverySources({ homeDir, includeCwd: false }).find(
      (source) => source.id === 'home-opencode'
    )?.path
    expect(root).toBe(join(homeDir, '.config', 'opencode', 'skills'))
  })
})
