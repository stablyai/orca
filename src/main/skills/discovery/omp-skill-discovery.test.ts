import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, parse, posix } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { isNativeChatSkillForAgent } from '../../../shared/native-chat/input/commands/native-chat-skill-visibility'
import { buildSkillDiscoverySources } from './skill-discovery-sources'
import { clearSkillDiscoveryCaches, discoverSkillsOnTarget } from './skill-discovery-target'

describe('OMP skill discovery', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
    clearSkillDiscoveryCaches()
  })

  it('honors OMP profile, PI_CODING_AGENT_DIR, and PI_CONFIG_DIR precedence', () => {
    const base = join(tmpdir(), 'relocated-omp-test', 'home')
    const ompRootPath = (args: Parameters<typeof buildSkillDiscoverySources>[0]) =>
      buildSkillDiscoverySources(args).find((source) => source.id === 'home-omp')?.path

    vi.stubEnv('OMP_PROFILE', '')
    vi.stubEnv('PI_PROFILE', '')
    vi.stubEnv('PI_CODING_AGENT_DIR', '')
    vi.stubEnv('PI_CONFIG_DIR', '.omp-work')
    expect(ompRootPath({ homeDir: base, includeCwd: false })).toBe(
      join(base, '.omp-work', 'agent', 'skills')
    )
    expect(ompRootPath({ homeDir: '/home/u', includeCwd: false, pathApi: posix })).toBe(
      '/home/u/.omp/agent/skills'
    )

    vi.stubEnv('PI_CODING_AGENT_DIR', '~/moved-omp')
    expect(ompRootPath({ homeDir: base, includeCwd: false })).toBe(
      join(base, 'moved-omp', 'skills')
    )

    vi.stubEnv('OMP_PROFILE', 'work')
    expect(ompRootPath({ homeDir: base, includeCwd: false })).toBe(
      join(base, '.omp-work', 'profiles', 'work', 'agent', 'skills')
    )

    // Explicit empty OMP_PROFILE clears PI_PROFILE instead of inheriting it.
    vi.stubEnv('OMP_PROFILE', '')
    vi.stubEnv('PI_PROFILE', 'fallback')
    expect(ompRootPath({ homeDir: base, includeCwd: false })).toBe(
      join(base, 'moved-omp', 'skills')
    )

    // An agent dir inherited from the bypassed PI_PROFILE is not a relocation.
    vi.stubEnv('PI_CODING_AGENT_DIR', join(base, '.omp-work', 'profiles', 'fallback', 'agent'))
    expect(ompRootPath({ homeDir: base, includeCwd: false })).toBe(
      join(base, '.omp-work', 'agent', 'skills')
    )

    vi.stubEnv('OMP_PROFILE', undefined)
    expect(ompRootPath({ homeDir: base, includeCwd: false })).toBe(
      join(base, '.omp-work', 'profiles', 'fallback', 'agent', 'skills')
    )

    // Reject invalid profile names, traversal config dirs, and root/home/ancestor agent dirs.
    vi.stubEnv('OMP_PROFILE', '../bad')
    expect(ompRootPath({ homeDir: base, includeCwd: false })).toBe(
      join(base, '.omp', 'agent', 'skills')
    )

    vi.stubEnv('OMP_PROFILE', '')
    vi.stubEnv('PI_PROFILE', '')
    vi.stubEnv('PI_CONFIG_DIR', '../outside')
    for (const unsafeDir of ['relative/omp', parse(base).root, base, dirname(base)]) {
      vi.stubEnv('PI_CODING_AGENT_DIR', unsafeDir)
      expect(ompRootPath({ homeDir: base, includeCwd: false })).toBe(
        join(base, '.omp', 'agent', 'skills')
      )
    }
  })

  it('exposes relocated PI_CODING_AGENT_DIR and named OMP profile skills to OMP chat', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-omp-skills-'))
    const home = join(dir, 'home')
    const repo = join(dir, 'repo')
    const relocatedAgentDir = join(dir, 'custom-pi-agent')
    const profileSkillDir = join(
      home,
      '.omp-work',
      'profiles',
      'work',
      'agent',
      'skills',
      'omp-profile-skill'
    )
    const sharedAgentSkillDir = join(relocatedAgentDir, 'skills', 'omp-agent-dir-skill')
    try {
      await mkdir(repo, { recursive: true })
      await mkdir(sharedAgentSkillDir, { recursive: true })
      await mkdir(profileSkillDir, { recursive: true })
      await writeFile(
        join(sharedAgentSkillDir, 'SKILL.md'),
        '---\nname: omp-agent-dir-skill\ndescription: Relocated agent dir skill\n---\n'
      )
      await writeFile(
        join(profileSkillDir, 'SKILL.md'),
        '---\nname: omp-profile-skill\ndescription: Named profile skill\n---\n'
      )

      vi.stubEnv('HOME', home)
      vi.stubEnv('USERPROFILE', home)
      vi.stubEnv('OMP_PROFILE', '')
      vi.stubEnv('PI_PROFILE', '')
      vi.stubEnv('PI_CONFIG_DIR', '')
      vi.stubEnv('PI_CODING_AGENT_DIR', relocatedAgentDir)

      const relocatedResult = await discoverSkillsOnTarget(
        { kind: 'native-host', cwd: repo, sourceKinds: ['home'] },
        [],
        { providerRootOverrides: {} }
      )
      const sharedSkill = relocatedResult.skills.find((s) => s.name === 'omp-agent-dir-skill')
      expect(sharedSkill).toBeDefined()
      expect(sharedSkill && isNativeChatSkillForAgent('omp', sharedSkill, relocatedResult)).toBe(
        true
      )
      expect(sharedSkill && isNativeChatSkillForAgent('pi', sharedSkill, relocatedResult)).toBe(
        true
      )
      expect(sharedSkill && isNativeChatSkillForAgent('codex', sharedSkill, relocatedResult)).toBe(
        false
      )

      clearSkillDiscoveryCaches()
      vi.stubEnv('PI_CONFIG_DIR', '.omp-work')
      vi.stubEnv('OMP_PROFILE', 'work')

      const profileResult = await discoverSkillsOnTarget(
        { kind: 'native-host', cwd: repo, sourceKinds: ['home'] },
        [],
        { providerRootOverrides: {} }
      )
      const profileSkill = profileResult.skills.find((s) => s.name === 'omp-profile-skill')
      expect(profileSkill).toBeDefined()
      expect(profileSkill && isNativeChatSkillForAgent('omp', profileSkill, profileResult)).toBe(
        true
      )
      expect(profileSkill && isNativeChatSkillForAgent('pi', profileSkill, profileResult)).toBe(
        false
      )
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})
