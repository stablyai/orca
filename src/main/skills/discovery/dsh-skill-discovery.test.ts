import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, posix } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { isNativeChatSkillForAgent } from '../../../shared/native-chat/input/commands/native-chat-skill-visibility'
import { buildSkillDiscoverySources } from './skill-discovery-sources'
import { clearSkillDiscoveryCaches, discoverSkillsOnTarget } from './skill-discovery-target'

describe('DSH skill discovery', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
    clearSkillDiscoveryCaches()
  })

  it('honors DSH_HOME on this host but not for another host path adapter', () => {
    const dshHome = join(tmpdir(), 'relocated-dsh')
    vi.stubEnv('DSH_HOME', dshHome)
    const dshRootPath = (args: Parameters<typeof buildSkillDiscoverySources>[0]) =>
      buildSkillDiscoverySources(args).find((source) => source.id === 'home-dsh')?.path
    expect(dshRootPath({ includeCwd: false })).toBe(join(dshHome, 'skills'))
    expect(dshRootPath({ homeDir: '/home/u', includeCwd: false, pathApi: posix })).toBe(
      '/home/u/.dsh/skills'
    )
  })

  it('offers DSH-only home skills to the DSH picker and not to other agents', async () => {
    const home = await mkdtemp(join(tmpdir(), 'orca-dsh-skills-'))
    try {
      vi.stubEnv('HOME', home)
      vi.stubEnv('USERPROFILE', home)
      vi.stubEnv('DSH_HOME', '')
      const dir = join(home, '.dsh', 'skills', 'dsh-only')
      await mkdir(dir, { recursive: true })
      await writeFile(join(dir, 'SKILL.md'), '---\nname: dsh-only\ndescription: Example\n---\n')

      const result = await discoverSkillsOnTarget(
        { kind: 'native-host', cwd: home, sourceKinds: ['home'] },
        [],
        { providerRootOverrides: {} }
      )
      const skill = result.skills.find((candidate) => candidate.name === 'dsh-only')
      expect(skill).toBeDefined()
      expect(skill && isNativeChatSkillForAgent('dsh', skill, result)).toBe(true)
      expect(skill && isNativeChatSkillForAgent('claude', skill, result)).toBe(false)
    } finally {
      await rm(home, { recursive: true, force: true })
    }
  })

  it("offers a repo's .dsh/skills to the DSH picker and not to other agents", async () => {
    const repo = await mkdtemp(join(tmpdir(), 'orca-dsh-project-skills-'))
    try {
      const dir = join(repo, '.dsh', 'skills', 'dsh-project')
      await mkdir(dir, { recursive: true })
      await writeFile(join(dir, 'SKILL.md'), '---\nname: dsh-project\ndescription: Example\n---\n')

      const result = await discoverSkillsOnTarget(
        { kind: 'native-host', cwd: repo, sourceKinds: ['repo'] },
        [],
        { providerRootOverrides: {} }
      )
      const skill = result.skills.find((candidate) => candidate.name === 'dsh-project')
      expect(skill).toBeDefined()
      expect(skill && isNativeChatSkillForAgent('dsh', skill, result)).toBe(true)
      expect(skill && isNativeChatSkillForAgent('claude', skill, result)).toBe(false)
    } finally {
      await rm(repo, { recursive: true, force: true })
    }
  })
})
