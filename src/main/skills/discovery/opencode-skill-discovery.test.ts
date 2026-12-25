import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, parse, posix } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { buildSkillDiscoverySources } from './skill-discovery-sources'
import { clearSkillDiscoveryCaches, discoverSkillsOnTarget } from './skill-discovery-target'

describe('OpenCode skill discovery', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
    clearSkillDiscoveryCaches()
  })

  it('honors XDG_CONFIG_HOME on this host but not for another host path adapter', () => {
    const configHome = join(tmpdir(), 'relocated-xdg-config')
    vi.stubEnv('OPENCODE_CONFIG_DIR', '')
    vi.stubEnv('ORCA_OPENCODE_CONFIG_DIR', '')
    vi.stubEnv('ORCA_OPENCODE_SOURCE_CONFIG_DIR', '')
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
    vi.stubEnv('OPENCODE_CONFIG_DIR', '')
    vi.stubEnv('ORCA_OPENCODE_CONFIG_DIR', '')
    vi.stubEnv('ORCA_OPENCODE_SOURCE_CONFIG_DIR', '')
    vi.stubEnv('XDG_CONFIG_HOME', '')
    vi.stubEnv('HOME', join(tmpdir(), 'process-home'))
    vi.stubEnv('USERPROFILE', join(tmpdir(), 'process-home'))
    const root = buildSkillDiscoverySources({ homeDir, includeCwd: false }).find(
      (source) => source.id === 'home-opencode'
    )?.path
    expect(root).toBe(join(homeDir, '.config', 'opencode', 'skills'))
  })

  it('honors OPENCODE_CONFIG_DIR over XDG_CONFIG_HOME and rejects unsafe overrides', () => {
    const base = join(tmpdir(), 'relocated-opencode-test', 'home')
    const xdgConfigHome = join(base, 'xdg-config')
    const configDir = join(base, 'opencode-config')
    const openCodeRootPath = (args: Parameters<typeof buildSkillDiscoverySources>[0]) =>
      buildSkillDiscoverySources(args).find((source) => source.id === 'home-opencode')?.path

    vi.stubEnv('ORCA_OPENCODE_CONFIG_DIR', '')
    vi.stubEnv('ORCA_OPENCODE_SOURCE_CONFIG_DIR', '')
    vi.stubEnv('XDG_CONFIG_HOME', xdgConfigHome)
    vi.stubEnv('OPENCODE_CONFIG_DIR', configDir)

    expect(openCodeRootPath({ homeDir: base, includeCwd: false })).toBe(join(configDir, 'skills'))
    expect(openCodeRootPath({ homeDir: '/home/u', includeCwd: false, pathApi: posix })).toBe(
      '/home/u/.config/opencode/skills'
    )

    // OpenCode does not expand ~ and rejects relative, root, home, and ancestor directories.
    for (const unsafeDir of [
      '~/opencode',
      'relative/opencode',
      parse(base).root,
      base,
      dirname(base)
    ]) {
      vi.stubEnv('OPENCODE_CONFIG_DIR', unsafeDir)
      expect(openCodeRootPath({ homeDir: base, includeCwd: false })).toBe(
        join(xdgConfigHome, 'opencode', 'skills')
      )
    }
  })

  it('unwraps an inherited Orca OpenCode overlay back to its source dir or XDG fallback', () => {
    const base = join(tmpdir(), 'overlay-opencode-test', 'home')
    const overlayDir = join(base, 'orca-overlay')
    const sourceDir = join(base, 'user-opencode')
    const explicitDir = join(base, 'explicit-opencode')
    const xdgConfigHome = join(base, 'xdg-config')
    const openCodeRootPath = () =>
      buildSkillDiscoverySources({ homeDir: base, includeCwd: false }).find(
        (source) => source.id === 'home-opencode'
      )?.path

    vi.stubEnv('XDG_CONFIG_HOME', xdgConfigHome)
    vi.stubEnv('OPENCODE_CONFIG_DIR', overlayDir)
    vi.stubEnv('ORCA_OPENCODE_CONFIG_DIR', overlayDir)
    vi.stubEnv('ORCA_OPENCODE_SOURCE_CONFIG_DIR', '')
    expect(openCodeRootPath()).toBe(join(xdgConfigHome, 'opencode', 'skills'))

    vi.stubEnv('ORCA_OPENCODE_SOURCE_CONFIG_DIR', sourceDir)
    expect(openCodeRootPath()).toBe(join(sourceDir, 'skills'))

    vi.stubEnv('OPENCODE_CONFIG_DIR', explicitDir)
    expect(openCodeRootPath()).toBe(join(explicitDir, 'skills'))
  })

  it('discovers skills from relocated OPENCODE_CONFIG_DIR with opencode ownership', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-opencode-skills-'))
    const home = join(dir, 'home')
    const repo = join(dir, 'repo')
    const configDir = join(dir, 'opencode-config')
    const skillDir = join(configDir, 'skills', 'opencode-relocated-skill')
    try {
      await mkdir(repo, { recursive: true })
      await mkdir(skillDir, { recursive: true })
      await writeFile(
        join(skillDir, 'SKILL.md'),
        '---\nname: opencode-relocated-skill\ndescription: Relocated OpenCode skill\n---\n'
      )

      vi.stubEnv('HOME', home)
      vi.stubEnv('USERPROFILE', home)
      vi.stubEnv('XDG_CONFIG_HOME', '')
      vi.stubEnv('ORCA_OPENCODE_CONFIG_DIR', '')
      vi.stubEnv('ORCA_OPENCODE_SOURCE_CONFIG_DIR', '')
      vi.stubEnv('OPENCODE_CONFIG_DIR', configDir)

      const result = await discoverSkillsOnTarget(
        { kind: 'native-host', cwd: repo, sourceKinds: ['home'] },
        [],
        { providerRootOverrides: {} }
      )
      const skill = result.skills.find((candidate) => candidate.name === 'opencode-relocated-skill')
      const source = result.sources.find((candidate) => candidate.id === 'home-opencode')
      expect(skill).toBeDefined()
      expect(source?.owner).toBe('opencode')
      expect(source?.path).toBe(join(configDir, 'skills'))
      expect(skill?.rootPaths).toContain(join(configDir, 'skills'))
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})
