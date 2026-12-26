import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, parse, posix } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  getNativeChatAgentProfile,
  readsSkillSource
} from '../../../shared/native-chat/input/commands/native-chat-agent-profiles'
import { buildSkillDeleteRootSet } from '../skill-delete/skill-delete-roots'
import { buildSkillDiscoverySources } from './skill-discovery-sources'
import { clearSkillDiscoveryCaches, discoverSkillsOnTarget } from './skill-discovery-target'

describe('Codex skill discovery', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
    clearSkillDiscoveryCaches()
  })

  it('honors CODEX_HOME for skills and plugin cache while keeping the default root for borrowers', () => {
    const home = join(tmpdir(), 'relocated-codex-test', 'home')
    const codexHome = join(home, 'custom-codex')
    vi.stubEnv('ORCA_CODEX_HOME', '')
    vi.stubEnv('CODEX_HOME', codexHome)

    const sources = buildSkillDiscoverySources({ homeDir: home, includeCwd: false })
    expect(sources.find((source) => source.id === 'home-codex')).toMatchObject({
      path: join(codexHome, 'skills'),
      owner: 'codex',
      readers: 'owner'
    })
    expect(sources.find((source) => source.id === 'home-codex-default')).toMatchObject({
      path: join(home, '.codex', 'skills'),
      owner: 'codex',
      readers: 'borrowers'
    })
    expect(sources.find((source) => source.id === 'codex-plugin-cache')?.path).toBe(
      join(codexHome, 'plugins', 'cache')
    )

    // Custom path adapters describe another host and must not read local CODEX_HOME.
    const remoteSources = buildSkillDiscoverySources({
      homeDir: '/home/u',
      includeCwd: false,
      pathApi: posix
    })
    expect(remoteSources.find((source) => source.id === 'home-codex')).toMatchObject({
      path: '/home/u/.codex/skills'
    })
    expect(remoteSources.find((source) => source.id === 'home-codex-default')).toBeUndefined()
    expect(remoteSources.find((source) => source.id === 'codex-plugin-cache')?.path).toBe(
      '/home/u/.codex/plugins/cache'
    )

    // Codex does not expand ~ and rejects relative, root, home, ancestor, or default-matching paths.
    for (const ignored of [
      '~/codex',
      'relative/codex',
      parse(home).root,
      home,
      dirname(home),
      join(home, '.codex')
    ]) {
      vi.stubEnv('CODEX_HOME', ignored)
      const fallback = buildSkillDiscoverySources({ homeDir: home, includeCwd: false })
      expect(fallback.find((source) => source.id === 'home-codex')?.path).toBe(
        join(home, '.codex', 'skills')
      )
      expect(fallback.find((source) => source.id === 'home-codex')?.readers).toBeUndefined()
      expect(fallback.find((source) => source.id === 'home-codex-default')).toBeUndefined()
      expect(fallback.find((source) => source.id === 'codex-plugin-cache')?.path).toBe(
        join(home, '.codex', 'plugins', 'cache')
      )
    }
  })

  it('ignores CODEX_HOME when it matches an inherited ORCA_CODEX_HOME managed home', () => {
    const home = join(tmpdir(), 'managed-codex-test', 'home')
    const managedHome = join(home, 'orca-managed-codex')
    const userHome = join(home, 'user-codex')

    vi.stubEnv('CODEX_HOME', managedHome)
    vi.stubEnv('ORCA_CODEX_HOME', managedHome)
    const managed = buildSkillDiscoverySources({ homeDir: home, includeCwd: false })
    expect(managed.find((source) => source.id === 'home-codex')?.path).toBe(
      join(home, '.codex', 'skills')
    )
    expect(managed.find((source) => source.id === 'codex-plugin-cache')?.path).toBe(
      join(home, '.codex', 'plugins', 'cache')
    )

    vi.stubEnv('CODEX_HOME', userHome)
    const overridden = buildSkillDiscoverySources({ homeDir: home, includeCwd: false })
    expect(overridden.find((source) => source.id === 'home-codex')?.path).toBe(
      join(userHome, 'skills')
    )
    expect(overridden.find((source) => source.id === 'codex-plugin-cache')?.path).toBe(
      join(userHome, 'plugins', 'cache')
    )
  })

  it('discovers relocated Codex home and plugin skills and preserves borrower visibility', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-codex-skills-'))
    const home = join(dir, 'home')
    const repo = join(dir, 'repo')
    const codexHome = join(dir, 'custom-codex')
    try {
      await mkdir(repo, { recursive: true })
      for (const [skillDir, name] of [
        [join(codexHome, 'skills', 'relocated-codex-skill'), 'relocated-codex-skill'],
        [
          join(codexHome, 'plugins', 'cache', 'acme', '1.0.0', 'skills', 'relocated-plugin-skill'),
          'relocated-plugin-skill'
        ],
        [join(home, '.codex', 'skills', 'default-codex-skill'), 'default-codex-skill']
      ]) {
        await mkdir(skillDir, { recursive: true })
        await writeFile(
          join(skillDir, 'SKILL.md'),
          `---\nname: ${name}\ndescription: Codex skill\n---\n`
        )
      }

      vi.stubEnv('HOME', home)
      vi.stubEnv('USERPROFILE', home)
      vi.stubEnv('ORCA_CODEX_HOME', '')
      vi.stubEnv('CODEX_HOME', codexHome)

      const result = await discoverSkillsOnTarget(
        { kind: 'native-host', cwd: repo, sourceKinds: ['home', 'plugin'] },
        [],
        { providerRootOverrides: {} }
      )
      const byName = new Map(result.skills.map((skill) => [skill.name, skill]))
      const sourcesByPath = new Map(result.sources.map((source) => [source.path, source]))

      const relocatedSkill = byName.get('relocated-codex-skill')
      const pluginSkill = byName.get('relocated-plugin-skill')
      const defaultSkill = byName.get('default-codex-skill')
      expect(relocatedSkill?.rootPaths).toContain(join(codexHome, 'skills'))
      expect(pluginSkill?.rootPaths).toContain(join(codexHome, 'plugins', 'cache'))
      expect(defaultSkill?.rootPaths).toContain(join(home, '.codex', 'skills'))

      const codexProfile = getNativeChatAgentProfile('codex')!
      const cursorProfile = getNativeChatAgentProfile('cursor')!
      expect(
        readsSkillSource(
          codexProfile,
          sourcesByPath.get(join(codexHome, 'skills'))!,
          relocatedSkill!
        )
      ).toBe(true)
      expect(
        readsSkillSource(
          codexProfile,
          sourcesByPath.get(join(home, '.codex', 'skills'))!,
          defaultSkill!
        )
      ).toBe(false)
      expect(
        readsSkillSource(
          cursorProfile,
          sourcesByPath.get(join(home, '.codex', 'skills'))!,
          defaultSkill!
        )
      ).toBe(true)
      expect(
        readsSkillSource(
          cursorProfile,
          sourcesByPath.get(join(codexHome, 'skills'))!,
          relocatedSkill!
        )
      ).toBe(false)

      const deleteRoots = await buildSkillDeleteRootSet({
        target: { kind: 'native-host', cwd: repo },
        repos: [],
        providerRootOverrides: {},
        homeDir: home
      })
      expect(deleteRoots.roots.map((root) => root.path)).toContain(join(codexHome, 'skills'))
      expect(deleteRoots.roots.map((root) => root.path)).toContain(
        join(codexHome, 'plugins', 'cache')
      )
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('collapses a linked CODEX_HOME/skills back into one shared root', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-codex-linked-skills-'))
    const home = join(dir, 'home')
    const repo = join(dir, 'repo')
    const codexHome = join(dir, 'linked-codex')
    const defaultSkills = join(home, '.codex', 'skills')
    try {
      await mkdir(repo, { recursive: true })
      await mkdir(join(defaultSkills, 'shared-codex-skill'), { recursive: true })
      await writeFile(
        join(defaultSkills, 'shared-codex-skill', 'SKILL.md'),
        '---\nname: shared-codex-skill\ndescription: Linked Codex skill\n---\n'
      )
      await mkdir(codexHome, { recursive: true })
      await symlink(
        defaultSkills,
        join(codexHome, 'skills'),
        process.platform === 'win32' ? 'junction' : undefined
      )

      vi.stubEnv('HOME', home)
      vi.stubEnv('USERPROFILE', home)
      vi.stubEnv('ORCA_CODEX_HOME', '')
      vi.stubEnv('CODEX_HOME', codexHome)

      const result = await discoverSkillsOnTarget(
        { kind: 'native-host', cwd: repo, sourceKinds: ['home'] },
        [],
        { providerRootOverrides: {} }
      )
      const codexSources = result.sources.filter((source) => source.owner === 'codex')
      expect(codexSources).toHaveLength(1)
      expect(codexSources[0]?.path).toBe(join(codexHome, 'skills'))
      expect(codexSources[0]?.readers).toBeUndefined()
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})
