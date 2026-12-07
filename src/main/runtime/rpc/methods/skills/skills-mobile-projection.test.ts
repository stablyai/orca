import { gzipSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import type {
  DiscoveredSkill,
  SkillDiscoveryResult,
  SkillDiscoverySource
} from '../../../../../shared/skills/discovery/skills'
import { PICKER_DESCRIPTION_MAX_CHARS } from '../../../../../shared/native-chat/input/composer/picker-text-bounds'
import { projectMobileSkillDiscoveryResult } from './skills-mobile-projection'

function buildBenchScaleSkillCatalog(): SkillDiscoveryResult {
  const sources: SkillDiscoverySource[] = [
    {
      id: 'home-claude',
      label: 'Claude Home',
      path: '/home/dev/.claude/skills',
      sourceKind: 'home',
      providers: ['claude'],
      owner: 'claude',
      exists: true
    },
    {
      id: 'home-codex',
      label: 'Codex Home',
      path: '/home/dev/.codex/skills',
      sourceKind: 'home',
      providers: ['codex'],
      owner: 'codex',
      exists: true
    },
    {
      id: 'home-shared',
      label: 'Shared Agent Skills',
      path: '/home/dev/.agents/skills',
      sourceKind: 'home',
      providers: ['agent-skills'],
      owner: null,
      exists: true
    },
    ...Array.from({ length: 44 }, (_, i) => ({
      id: `missing-${i}`,
      label: `Missing Source ${i}`,
      path: `/home/dev/.config/missing-${i}/skills`,
      sourceKind: 'repo' as const,
      providers: ['agent-skills' as const],
      owner: null,
      exists: false
    }))
  ]

  const longDesc =
    'Comprehensive multi-step workflow skill description covering architecture, testing, verification, error handling, edge cases, and deployment steps across local and remote environments. '.repeat(
      4
    )

  const skills: DiscoveredSkill[] = [
    ...Array.from({ length: 240 }, (_, i) => ({
      id: `claude-skill-${i}`,
      name: `claude-skill-${i}`,
      description: `Skill ${i}: ${longDesc}`,
      providers: ['claude' as const],
      sourceKind: 'home' as const,
      sourceLabel: 'Claude Home',
      rootPath: '/home/dev/.claude/skills',
      rootPaths: ['/home/dev/.claude/skills'],
      directoryPath: `/home/dev/.claude/skills/claude-skill-${i}`,
      skillFilePath: `/home/dev/.claude/skills/claude-skill-${i}/SKILL.md`,
      installed: true,
      updatedAt: 1_700_000_000_000
    })),
    ...Array.from({ length: 120 }, (_, i) => ({
      id: `codex-skill-${i}`,
      name: `codex-skill-${i}`,
      description: `Codex skill ${i}: ${longDesc}`,
      providers: ['codex' as const],
      sourceKind: 'home' as const,
      sourceLabel: 'Codex Home',
      rootPath: '/home/dev/.codex/skills',
      rootPaths: ['/home/dev/.codex/skills'],
      directoryPath: `/home/dev/.codex/skills/codex-skill-${i}`,
      skillFilePath: `/home/dev/.codex/skills/codex-skill-${i}/SKILL.md`,
      installed: true,
      updatedAt: 1_700_000_000_000
    })),
    ...Array.from({ length: 80 }, (_, i) => ({
      id: `shared-skill-${i}`,
      name: `shared-skill-${i}`,
      description: `Shared skill ${i}: ${longDesc}`,
      providers: ['agent-skills' as const],
      sourceKind: 'home' as const,
      sourceLabel: 'Shared Agent Skills',
      rootPath: '/home/dev/.agents/skills',
      rootPaths: ['/home/dev/.agents/skills'],
      directoryPath: `/home/dev/.agents/skills/shared-skill-${i}`,
      skillFilePath: `/home/dev/.agents/skills/shared-skill-${i}/SKILL.md`,
      installed: true,
      updatedAt: 1_700_000_000_000
    })),
    {
      id: 'plugin-skill',
      name: 'Unsafe Plugin Name With Spaces',
      description: 'Plugin skill description',
      providers: ['claude'],
      sourceKind: 'plugin',
      sourceLabel: 'My Plugin',
      pluginName: 'my-plugin',
      rootPath: '/home/dev/.claude/skills',
      rootPaths: ['/home/dev/.claude/skills'],
      directoryPath: '/home/dev/.claude/plugins/my-plugin/skills/review-pr',
      skillFilePath: '/home/dev/.claude/plugins/my-plugin/skills/review-pr/SKILL.md',
      installed: true,
      updatedAt: 1_700_000_000_000
    },
    {
      id: 'uninstalled-skill',
      name: 'not-installed',
      description: 'Should be filtered out for mobile',
      providers: ['claude'],
      sourceKind: 'bundled',
      sourceLabel: 'Bundled',
      rootPath: '/home/dev/.claude/skills',
      directoryPath: '/home/dev/.claude/skills/not-installed',
      skillFilePath: '/home/dev/.claude/skills/not-installed/SKILL.md',
      installed: false,
      updatedAt: null
    }
  ]

  return { skills, sources, scannedAt: 1_700_000_000_000 }
}

describe('projectMobileSkillDiscoveryResult', () => {
  it('leaves desktop replies untouched', () => {
    const catalog = buildBenchScaleSkillCatalog()
    const reply = projectMobileSkillDiscoveryResult(catalog, {}, false)
    expect(reply).toBe(catalog)
  })

  it('preserves full legacy mobile schema while capping descriptions and dropping dead sources/uninstalled skills', () => {
    const catalog = buildBenchScaleSkillCatalog()
    const reply = projectMobileSkillDiscoveryResult(catalog, {}, true)
    expect('sources' in reply).toBe(true)
    if ('sources' in reply) {
      expect(reply.sources.every((source) => source.exists)).toBe(true)
      expect(reply.sources.length).toBe(3)
      expect(reply.skills.every((skill) => skill.installed)).toBe(true)
      for (const skill of reply.skills) {
        if (skill.description) {
          expect(skill.description.length).toBeLessThanOrEqual(PICKER_DESCRIPTION_MAX_CHARS)
        }
        expect(typeof skill.id).toBe('string')
        expect(typeof skill.rootPath).toBe('string')
        expect(typeof skill.directoryPath).toBe('string')
        expect(typeof skill.skillFilePath).toBe('string')
      }
    }
  })

  it('cuts Bench-scale 440-skill discovery by >80% in compact mode and returns <100 B unchanged snapshots on repeat open', () => {
    const catalog = buildBenchScaleSkillCatalog()
    const fullJson = JSON.stringify(catalog)
    const fullRaw = Buffer.byteLength(fullJson, 'utf8')
    const fullGz1 = gzipSync(Buffer.from(fullJson, 'utf8'), { level: 1 }).length

    const compactReply = projectMobileSkillDiscoveryResult(
      catalog,
      { agent: 'codex', compact: true, afterSnapshotId: null },
      true
    )
    expect('compact' in compactReply && compactReply.compact).toBe(true)
    expect('snapshotId' in compactReply && typeof compactReply.snapshotId === 'string').toBe(true)

    const compactJson = JSON.stringify(compactReply)
    const compactRaw = Buffer.byteLength(compactJson, 'utf8')
    const compactGz1 = gzipSync(Buffer.from(compactJson, 'utf8'), { level: 1 }).length

    expect(fullRaw).toBeGreaterThan(400_000)
    expect(compactRaw).toBeLessThan(80_000)
    expect(compactRaw / fullRaw).toBeLessThan(0.2)
    expect(compactGz1 / fullGz1).toBeLessThan(0.35)

    // Plugin & unsafe-name skills preserve basename directoryPath & pluginName for Claude.
    const claudeCompact = projectMobileSkillDiscoveryResult(
      catalog,
      { agent: 'claude', compact: true, afterSnapshotId: null },
      true
    )
    if ('compact' in claudeCompact) {
      const plugin = claudeCompact.skills.find((s) => s.pluginName === 'my-plugin')
      expect(plugin).toMatchObject({
        pluginName: 'my-plugin',
        directoryPath: 'review-pr'
      })
      const normal = claudeCompact.skills.find((s) => s.name === 'claude-skill-0')
      expect(normal?.directoryPath).toBeUndefined()
    }

    // Repeat open with matching snapshotId returns <100 B `{ unchanged: true, snapshotId }`.
    const snapshotId = 'snapshotId' in compactReply ? compactReply.snapshotId : undefined
    const repeat = projectMobileSkillDiscoveryResult(
      catalog,
      { agent: 'codex', compact: true, afterSnapshotId: snapshotId },
      true
    )
    expect(repeat).toEqual({ unchanged: true, snapshotId })
    expect(Buffer.byteLength(JSON.stringify(repeat), 'utf8')).toBeLessThan(100)
  })
})
