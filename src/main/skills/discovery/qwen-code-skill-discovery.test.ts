import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, parse, posix } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  isNativeChatSkillForAgent,
  nativeChatSessionSkills
} from '../../../shared/native-chat/input/commands/native-chat-skill-visibility'
import { buildSkillDiscoverySources } from './skill-discovery-sources'
import { clearSkillDiscoveryCaches, discoverSkillsOnTarget } from './skill-discovery-target'

describe('Qwen Code skill discovery', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
    clearSkillDiscoveryCaches()
  })

  it('rejects unsafe Qwen env overrides and keeps POSIX defaults for foreign hosts', () => {
    const base = join(tmpdir(), 'relocated-qwen-test', 'home')
    const qwenRootPath = (args: Parameters<typeof buildSkillDiscoverySources>[0]) =>
      buildSkillDiscoverySources(args).find((source) => source.id === 'home-qwen-code')?.path

    vi.stubEnv('QWEN_CONFIG_DIR', '')
    vi.stubEnv('QWEN_CLI_HOME', '')
    vi.stubEnv('QWEN_HOME', join(base, 'qwen-home'))
    expect(qwenRootPath({ homeDir: base, includeCwd: false })).toBe(
      join(base, 'qwen-home', 'skills')
    )
    expect(qwenRootPath({ homeDir: '/home/u', includeCwd: false, pathApi: posix })).toBe(
      '/home/u/.qwen/skills'
    )

    vi.stubEnv('QWEN_CLI_HOME', join(base, 'cli-home'))
    expect(qwenRootPath({ homeDir: base, includeCwd: false })).toBe(
      join(base, 'cli-home', '.qwen', 'skills')
    )

    vi.stubEnv('QWEN_CONFIG_DIR', join(base, 'config-dir'))
    expect(qwenRootPath({ homeDir: base, includeCwd: false })).toBe(
      join(base, 'config-dir', 'skills')
    )

    // Reject filesystem root, user home, and ancestors of home so env overrides cannot widen discovery roots.
    for (const unsafeDir of [parse(base).root, base, dirname(base)]) {
      vi.stubEnv('QWEN_CONFIG_DIR', unsafeDir)
      expect(qwenRootPath({ homeDir: base, includeCwd: false })).toBe(join(base, '.qwen', 'skills'))
    }
  })

  it('offers Qwen Code home and project .qwen/skills only to qwen-code and defers once live commands arrive', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-qwen-skills-'))
    const home = join(dir, 'home')
    const repo = join(dir, 'repo')
    try {
      vi.stubEnv('HOME', home)
      vi.stubEnv('USERPROFILE', home)
      vi.stubEnv('QWEN_CONFIG_DIR', '')
      vi.stubEnv('QWEN_CLI_HOME', '')
      vi.stubEnv('QWEN_HOME', '')
      vi.stubEnv('HERMES_HOME', '')
      vi.stubEnv('DSH_HOME', '')
      vi.stubEnv('XDG_CONFIG_HOME', '')
      const homeSkillDir = join(home, '.qwen', 'skills', 'qwen-home-only')
      const repoSkillDir = join(repo, '.qwen', 'skills', 'qwen-repo-only')
      await mkdir(homeSkillDir, { recursive: true })
      await mkdir(repoSkillDir, { recursive: true })
      await writeFile(
        join(homeSkillDir, 'SKILL.md'),
        '---\nname: qwen-home-only\ndescription: Home skill\n---\n'
      )
      await writeFile(
        join(repoSkillDir, 'SKILL.md'),
        '---\nname: qwen-repo-only\ndescription: Repo skill\n---\n'
      )

      const result = await discoverSkillsOnTarget(
        { kind: 'native-host', cwd: repo, sourceKinds: ['home', 'repo'] },
        [],
        { providerRootOverrides: {} }
      )
      for (const name of ['qwen-home-only', 'qwen-repo-only']) {
        const skill = result.skills.find((candidate) => candidate.name === name)
        expect(skill).toBeDefined()
        expect(skill && isNativeChatSkillForAgent('qwen-code', skill, result)).toBe(true)
        // Codex reads shared roots, so false here proves .qwen/skills stays owned by qwen-code.
        expect(skill && isNativeChatSkillForAgent('codex', skill, result)).toBe(false)
      }
      expect(
        nativeChatSessionSkills('qwen-code', [{ name: 'qwen-home-only', kind: 'command' }])
      ).toEqual([])
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})
