import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, parse, posix } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { buildSkillDiscoverySources } from './skill-discovery-sources'
import { clearSkillDiscoveryCaches, discoverSkillsOnTarget } from './skill-discovery-target'

function openCodeRootPaths(args: Parameters<typeof buildSkillDiscoverySources>[0]): string[] {
  return buildSkillDiscoverySources({ ...args, includeCwd: false })
    .filter((source) => source.owner === 'opencode')
    .map((source) => source.path)
}

describe('OpenCode skill discovery', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
    clearSkillDiscoveryCaches()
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

  it('adds a safe OPENCODE_CONFIG_DIR beside the global root on this host only', () => {
    const home = join(tmpdir(), 'relocated-opencode-test', 'home')
    const xdgConfigHome = join(home, 'xdg-config')
    const globalRoot = join(xdgConfigHome, 'opencode', 'skills')
    const configDir = join(home, 'opencode-config')
    vi.stubEnv('ORCA_OPENCODE_CONFIG_DIR', '')
    vi.stubEnv('ORCA_OPENCODE_SOURCE_CONFIG_DIR', '')
    vi.stubEnv('XDG_CONFIG_HOME', xdgConfigHome)

    vi.stubEnv('OPENCODE_CONFIG_DIR', configDir)
    expect(openCodeRootPaths({ homeDir: home })).toEqual([globalRoot, join(configDir, 'skills')])
    expect(openCodeRootPaths({ homeDir: '/home/u', pathApi: posix })).toEqual([
      '/home/u/.config/opencode/skills'
    ])

    // OpenCode does not expand ~; the global folder itself must not be listed twice.
    for (const ignoredDir of [
      '~/opencode',
      'relative/opencode',
      parse(home).root,
      home,
      dirname(home),
      join(xdgConfigHome, 'opencode')
    ]) {
      vi.stubEnv('OPENCODE_CONFIG_DIR', ignoredDir)
      expect(openCodeRootPaths({ homeDir: home })).toEqual([globalRoot])
    }
  })

  it('never lists an inherited Orca overlay as a user skill root', () => {
    const home = join(tmpdir(), 'overlay-opencode-test', 'home')
    const globalRoot = join(home, '.config', 'opencode', 'skills')
    const overlayDir = join(home, 'orca-overlay')
    const sourceDir = join(home, 'user-opencode')
    const explicitDir = join(home, 'explicit-opencode')
    vi.stubEnv('XDG_CONFIG_HOME', '')

    const cases = [
      { primary: overlayDir, overlay: overlayDir, source: '', expected: [] },
      { primary: overlayDir, overlay: overlayDir, source: sourceDir, expected: [sourceDir] },
      { primary: overlayDir, overlay: '', source: sourceDir, expected: [sourceDir] },
      { primary: explicitDir, overlay: overlayDir, source: sourceDir, expected: [explicitDir] }
    ]
    for (const { primary, overlay, source, expected } of cases) {
      vi.stubEnv('OPENCODE_CONFIG_DIR', primary)
      vi.stubEnv('ORCA_OPENCODE_CONFIG_DIR', overlay)
      vi.stubEnv('ORCA_OPENCODE_SOURCE_CONFIG_DIR', source)
      expect(openCodeRootPaths({ homeDir: home })).toEqual([
        globalRoot,
        ...expected.map((dir) => join(dir, 'skills'))
      ])
    }
  })

  it('discovers skills from both the global folder and OPENCODE_CONFIG_DIR', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-opencode-skills-'))
    const xdgConfigHome = join(dir, 'xdg-config')
    const configDir = join(dir, 'opencode-config')
    try {
      for (const [root, name] of [
        [join(xdgConfigHome, 'opencode', 'skills'), 'opencode-global-skill'],
        [join(configDir, 'skills'), 'opencode-relocated-skill']
      ]) {
        await mkdir(join(root, name), { recursive: true })
        await writeFile(
          join(root, name, 'SKILL.md'),
          `---\nname: ${name}\ndescription: OpenCode skill\n---\n`
        )
      }
      vi.stubEnv('XDG_CONFIG_HOME', xdgConfigHome)
      vi.stubEnv('ORCA_OPENCODE_CONFIG_DIR', '')
      vi.stubEnv('ORCA_OPENCODE_SOURCE_CONFIG_DIR', '')
      vi.stubEnv('OPENCODE_CONFIG_DIR', configDir)

      const { skills } = await discoverSkillsOnTarget(
        { kind: 'native-host', cwd: dir, sourceKinds: ['home'] },
        [],
        { providerRootOverrides: {} }
      )
      const rootsByName = new Map(skills.map((skill) => [skill.name, skill.rootPaths]))
      expect(rootsByName.get('opencode-global-skill')).toEqual([
        join(xdgConfigHome, 'opencode', 'skills')
      ])
      expect(rootsByName.get('opencode-relocated-skill')).toEqual([join(configDir, 'skills')])
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})
