import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { isNativeChatSkillForAgent } from '../../../shared/native-chat/input/commands/native-chat-skill-visibility'
import { buildSkillDiscoverySources } from './skill-discovery-sources'
import { clearSkillDiscoveryCaches, discoverSkillsOnTarget } from './skill-discovery-target'

describe('OpenCode XDG skill discovery', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
    clearSkillDiscoveryCaches()
  })

  it('honors XDG_CONFIG_HOME on this host but not for another host path adapter', () => {
    const xdg = join(tmpdir(), 'relocated-xdg')
    vi.stubEnv('XDG_CONFIG_HOME', xdg)
    const opencodeRootPath = (args: Parameters<typeof buildSkillDiscoverySources>[0]) =>
      buildSkillDiscoverySources(args).find((source) => source.id === 'home-opencode-xdg')?.path
    expect(opencodeRootPath({ includeCwd: false })).toBe(join(xdg, 'opencode', 'skills'))
    // Another host's env is unreadable here; its default root alone.
    expect(
      opencodeRootPath({
        homeDir: '/home/u',
        includeCwd: false,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a partial path adapter asserts only that custom adapters keep the default root
        pathApi: { join, posix: undefined } as never
      })
    ).toBeUndefined()
  })

  it('offers XDG OpenCode home skills to the OpenCode picker', async () => {
    const xdg = await mkdtemp(join(tmpdir(), 'orca-xdg-opencode-'))
    try {
      vi.stubEnv('XDG_CONFIG_HOME', xdg)
      const dir = join(xdg, 'opencode', 'skills', 'xdg-only')
      await mkdir(dir, { recursive: true })
      await writeFile(join(dir, 'SKILL.md'), '---\nname: xdg-only\ndescription: Example\n---\n')

      const result = await discoverSkillsOnTarget(
        { kind: 'native-host', cwd: xdg, sourceKinds: ['home'] },
        [],
        { providerRootOverrides: {} }
      )
      const skill = result.skills.find((candidate) => candidate.name === 'xdg-only')
      expect(skill).toBeDefined()
      expect(skill && isNativeChatSkillForAgent('opencode', skill, result)).toBe(true)
    } finally {
      await rm(xdg, { recursive: true, force: true })
    }
  })
})
