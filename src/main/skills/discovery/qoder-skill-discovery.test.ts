import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, parse, posix } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { buildSkillDiscoverySources } from './skill-discovery-sources'
import { clearSkillDiscoveryCaches, discoverSkillsOnTarget } from './skill-discovery-target'

describe('Qoder skill discovery', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
    clearSkillDiscoveryCaches()
  })

  it('honors QODER_CONFIG_DIR over QODER_CLI_HOME and rejects unsafe overrides', () => {
    const base = join(tmpdir(), 'relocated-qoder-test', 'home')
    const qoderRootPath = (args: Parameters<typeof buildSkillDiscoverySources>[0]) =>
      buildSkillDiscoverySources(args).find((source) => source.id === 'home-qoder')?.path

    vi.stubEnv('QODER_CONFIG_DIR', '')
    vi.stubEnv('QODER_CLI_HOME', join(base, 'cli-home'))
    expect(qoderRootPath({ homeDir: base, includeCwd: false })).toBe(
      join(base, 'cli-home', '.qoder', 'skills')
    )
    expect(qoderRootPath({ homeDir: '/home/u', includeCwd: false, pathApi: posix })).toBe(
      '/home/u/.qoder/skills'
    )

    vi.stubEnv('QODER_CONFIG_DIR', join(base, 'config-dir'))
    expect(qoderRootPath({ homeDir: base, includeCwd: false })).toBe(
      join(base, 'config-dir', 'skills')
    )

    // Qoder does not expand ~ and rejects relative, root, home, and ancestor directories.
    vi.stubEnv('QODER_CLI_HOME', '')
    for (const unsafeDir of ['~/qoder', 'relative/qoder', parse(base).root, base, dirname(base)]) {
      vi.stubEnv('QODER_CONFIG_DIR', unsafeDir)
      expect(qoderRootPath({ homeDir: base, includeCwd: false })).toBe(
        join(base, '.qoder', 'skills')
      )
    }
  })

  it('discovers skills from relocated QODER_CONFIG_DIR with qoder ownership', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-qoder-skills-'))
    const home = join(dir, 'home')
    const repo = join(dir, 'repo')
    const configDir = join(dir, 'qoder-config')
    const skillDir = join(configDir, 'skills', 'qoder-relocated-skill')
    try {
      await mkdir(repo, { recursive: true })
      await mkdir(skillDir, { recursive: true })
      await writeFile(
        join(skillDir, 'SKILL.md'),
        '---\nname: qoder-relocated-skill\ndescription: Relocated Qoder skill\n---\n'
      )

      vi.stubEnv('HOME', home)
      vi.stubEnv('USERPROFILE', home)
      vi.stubEnv('QODER_CONFIG_DIR', configDir)
      vi.stubEnv('QODER_CLI_HOME', '')

      const result = await discoverSkillsOnTarget(
        { kind: 'native-host', cwd: repo, sourceKinds: ['home'] },
        [],
        { providerRootOverrides: {} }
      )
      const skill = result.skills.find((candidate) => candidate.name === 'qoder-relocated-skill')
      const source = result.sources.find((candidate) => candidate.id === 'home-qoder')
      expect(skill).toBeDefined()
      expect(source?.owner).toBe('qoder')
      expect(source?.path).toBe(join(configDir, 'skills'))
      expect(skill?.rootPaths).toContain(join(configDir, 'skills'))
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})
