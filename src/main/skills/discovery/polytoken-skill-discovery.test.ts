import { tmpdir } from 'node:os'
import { join, posix } from 'node:path'
import { expect, it, vi } from 'vitest'
import { resolveSkillProviderDestinations } from '../providers/skill-provider-destinations'
import { parseWslUncPath } from '../../../shared/file-access/wsl-paths'
import { SKILL_INSTALL_PROVIDERS } from '../../../shared/skills/installation/skill-install-providers'
import { resolveWslSkillProviderRoots } from '../providers/skill-provider-runtime-roots'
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

it('uses the guest Polytoken root for discovery but keeps installation canonical', async () => {
  const homes = SKILL_INSTALL_PROVIDERS.filter((provider) => provider.homeEnv).map(() => '')
  const probe = async () => ['/home/u', '/home/u/xdg', '', ...homes, ''].join('\0')
  const fromGuest = async (override: string, xdg = '') => {
    const result = await resolveWslSkillProviderRoots('Ubuntu', 'discovery', async () =>
      ['/home/u', xdg, override, ...homes, ''].join('\0')
    )
    return parseWslUncPath(result.polytoken ?? '')?.linuxPath
  }
  expect(await fromGuest('/home/u/custom', '/home/u/xdg')).toBe('/home/u/custom/skills')
  expect(await fromGuest('/home/u')).toBe('/home/u/skills')
  expect(await fromGuest('/home')).toBe('/home/skills')
  const saved = await resolveWslSkillProviderRoots('Ubuntu', 'discovery', probe, {
    POLYTOKEN_CONFIG_PATH: '/custom'
  })
  expect(parseWslUncPath(saved.polytoken ?? '')?.linuxPath).toBe('/custom/skills')
  const unresolved = await resolveWslSkillProviderRoots('Ubuntu', 'discovery', async () => null)
  expect(
    buildSkillDiscoverySources({
      pathApi: posix,
      homeDir: '/home/u',
      includeCwd: false,
      providerRootOverrides: unresolved
    }).some((r) => r.id === 'home-polytoken')
  ).toBe(false)
  expect(await fromGuest('/')).toBeUndefined()
  expect(await fromGuest('', '/home/u/xdg ')).toBe('/home/u/xdg /polytoken/skills')
  const roots = await resolveWslSkillProviderRoots('Ubuntu', 'discovery', probe)
  const guest = buildSkillDiscoverySources({
    pathApi: posix,
    homeDir: '/home/u',
    includeCwd: false,
    providerRootOverrides: { polytoken: parseWslUncPath(roots.polytoken ?? '')?.linuxPath }
  })
  expect(guest.filter((r) => r.owner === 'polytoken').map((r) => r.path)).toEqual([
    '/home/u/xdg/polytoken/skills'
  ])
  expect((await resolveWslSkillProviderRoots('Ubuntu', 'install', probe)).polytoken).toBeUndefined()
})
