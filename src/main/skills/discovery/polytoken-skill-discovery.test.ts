import { tmpdir } from 'node:os'
import { join, posix } from 'node:path'
import { expect, it, vi } from 'vitest'
import { resolveSkillProviderDestinations } from '../providers/skill-provider-destinations'
import { buildSkillDiscoverySources } from './skill-discovery-sources'

it('installs to shared roots and never applies desktop XDG paths to guest skill scans', () => {
  const home = join(tmpdir(), 'my-home')
  const relocated = join(home, 'alternate')
  vi.stubEnv('XDG_CONFIG_HOME', relocated)
  try {
    vi.stubEnv('POLYTOKEN_CONFIG_PATH', undefined)
    if (process.platform !== 'win32') {
      const localRoot = () =>
        buildSkillDiscoverySources({ homeDir: home, includeCwd: false }).find(
          (r) => r.id === 'home-polytoken'
        )?.path
      expect(localRoot()).toBe(join(relocated, 'polytoken', 'skills'))
      vi.stubEnv('POLYTOKEN_CONFIG_PATH', join(home, 'custom'))
      expect(localRoot()).toBe(join(home, 'custom', 'skills'))
    }
    const guest = buildSkillDiscoverySources({ pathApi: posix, homeDir: '/home/u', cwd: '/work' })
    expect(guest.map((r) => r.path)).toEqual(
      expect.arrayContaining(['/home/u/.config/polytoken/skills', '/work/.polytoken/skills'])
    )
    for (const scope of ['global', 'workspace'] as const) {
      const workspace = join(home, 'repo')
      const [destination] = resolveSkillProviderDestinations({
        scope,
        homeDirectory: home,
        workspaceDirectory: workspace,
        detectedProviders: ['polytoken']
      })
      expect(destination?.rootPath).toBe(
        join(scope === 'global' ? home : workspace, '.agents', 'skills')
      )
    }
  } finally {
    vi.unstubAllEnvs()
  }
})
