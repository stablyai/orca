import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, posix } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { isNativeChatSkillForAgent } from '../../../shared/native-chat/input/commands/native-chat-skill-visibility'
import { buildSkillDiscoverySources } from './skill-discovery-sources'
import { clearSkillDiscoveryCaches, discoverSkillsOnTarget } from './skill-discovery-target'

describe('Hermes skill discovery', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
    clearSkillDiscoveryCaches()
  })

  it('follows HERMES_HOME and sticky active_profile on this host', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-hermes-skill-roots-'))
    try {
      const home = join(dir, 'home')
      const defaultRoot = join(home, '.hermes')
      const defaultWorkProfile = join(defaultRoot, 'profiles', 'work')
      const customRoot = join(dir, 'custom-hermes')
      const customCoderProfile = join(customRoot, 'profiles', 'coder')
      const customPinnedProfile = join(customRoot, 'profiles', 'pinned')
      await mkdir(defaultWorkProfile, { recursive: true })
      await mkdir(customCoderProfile, { recursive: true })
      await mkdir(customPinnedProfile, { recursive: true })

      const hermesRootPath = (args: Parameters<typeof buildSkillDiscoverySources>[0]) =>
        buildSkillDiscoverySources(args).find((source) => source.id === 'home-hermes')?.path

      vi.stubEnv('LOCALAPPDATA', '')
      vi.stubEnv('HERMES_HOME', '')
      expect(hermesRootPath({ homeDir: home, includeCwd: false })).toBe(join(defaultRoot, 'skills'))

      await writeFile(join(defaultRoot, 'active_profile'), 'Work\n', 'utf8')
      expect(hermesRootPath({ homeDir: home, includeCwd: false })).toBe(
        join(defaultWorkProfile, 'skills')
      )
      expect(hermesRootPath({ homeDir: '/home/u', includeCwd: false, pathApi: posix })).toBe(
        '/home/u/.hermes/skills'
      )

      // Relative HERMES_HOME is ignored and falls back to the default home (and its active profile).
      vi.stubEnv('HERMES_HOME', 'relative/hermes')
      expect(hermesRootPath({ homeDir: home, includeCwd: false })).toBe(
        join(defaultWorkProfile, 'skills')
      )

      // Custom HERMES_HOME root follows its own active_profile.
      await writeFile(join(customRoot, 'active_profile'), 'coder\n', 'utf8')
      vi.stubEnv('HERMES_HOME', customRoot)
      expect(hermesRootPath({ homeDir: home, includeCwd: false })).toBe(
        join(customCoderProfile, 'skills')
      )

      // HERMES_HOME already inside profiles/ stays pinned to that profile.
      vi.stubEnv('HERMES_HOME', customPinnedProfile)
      expect(hermesRootPath({ homeDir: home, includeCwd: false })).toBe(
        join(customPinnedProfile, 'skills')
      )

      // Invalid, default, or missing active_profile values fall back to the root home.
      vi.stubEnv('HERMES_HOME', customRoot)
      for (const marker of ['default\n', '../escape\n', 'missing-profile\n']) {
        await writeFile(join(customRoot, 'active_profile'), marker, 'utf8')
        expect(hermesRootPath({ homeDir: home, includeCwd: false })).toBe(
          join(customRoot, 'skills')
        )
      }
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('exposes active Hermes profile skills to Hermes chat', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-hermes-skills-'))
    const home = join(dir, 'home')
    const repo = join(dir, 'repo')
    const hermesRoot = join(home, '.hermes')
    const profileSkillDir = join(hermesRoot, 'profiles', 'work', 'skills', 'hermes-profile-skill')
    const rootSkillDir = join(hermesRoot, 'skills', 'hermes-root-skill')
    try {
      await mkdir(repo, { recursive: true })
      await mkdir(profileSkillDir, { recursive: true })
      await mkdir(rootSkillDir, { recursive: true })
      await writeFile(join(hermesRoot, 'active_profile'), 'work\n', 'utf8')
      await writeFile(
        join(profileSkillDir, 'SKILL.md'),
        '---\nname: hermes-profile-skill\ndescription: Active profile skill\n---\nBody\n',
        'utf8'
      )
      await writeFile(
        join(rootSkillDir, 'SKILL.md'),
        '---\nname: hermes-root-skill\ndescription: Root skill\n---\nBody\n',
        'utf8'
      )

      vi.stubEnv('LOCALAPPDATA', '')
      vi.stubEnv('HERMES_HOME', '')
      const result = await discoverSkillsOnTarget({ kind: 'local', homeDir: home, cwd: repo }, [])
      const profileSkill = result.skills.find((skill) => skill.name === 'hermes-profile-skill')
      expect(profileSkill).toBeDefined()
      expect(isNativeChatSkillForAgent(profileSkill!, 'hermes')).toBe(true)
      expect(result.skills.some((skill) => skill.name === 'hermes-root-skill')).toBe(false)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})
