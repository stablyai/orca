import { describe, expect, it } from 'vitest'
import { skillDiscoveryReplySchema } from './mobile-native-chat-skill-reply-schema'

describe('skillDiscoveryReplySchema', () => {
  it('accepts and preserves decoded rows for unchanged, compact, and legacy full replies', () => {
    const unchanged = skillDiscoveryReplySchema.safeParse({
      unchanged: true,
      snapshotId: 'abc123'
    })
    expect(unchanged.success).toBe(true)
    if (unchanged.success) {
      expect(unchanged.data).toEqual({
        kind: 'unchanged',
        snapshotId: 'abc123'
      })
    }

    const compact = skillDiscoveryReplySchema.safeParse({
      compact: true,
      snapshotId: 'snap-1',
      skills: [
        {
          name: 'review-pr',
          description: 'Review a pull request',
          sourceKind: 'plugin',
          skillFilePath: '/home/dev/.claude/plugins/p/skills/review-pr/SKILL.md',
          pluginName: 'p',
          directoryPath: 'review-pr'
        }
      ]
    })
    expect(compact.success).toBe(true)
    if (compact.success) {
      expect(compact.data).toEqual({
        kind: 'compact',
        snapshotId: 'snap-1',
        skills: [
          {
            name: 'review-pr',
            description: 'Review a pull request',
            sourceKind: 'plugin',
            skillFilePath: '/home/dev/.claude/plugins/p/skills/review-pr/SKILL.md',
            pluginName: 'p',
            directoryPath: 'review-pr'
          }
        ]
      })
    }

    const legacy = skillDiscoveryReplySchema.safeParse({
      skills: [
        {
          id: 'skill-1',
          name: 'test-skill',
          description: null,
          providers: ['claude'],
          sourceKind: 'home',
          sourceLabel: 'Home',
          rootPath: '/home/dev/.claude/skills',
          directoryPath: '/home/dev/.claude/skills/test-skill',
          skillFilePath: '/home/dev/.claude/skills/test-skill/SKILL.md',
          installed: true,
          updatedAt: null
        }
      ],
      sources: [
        {
          id: 'src-1',
          label: 'Home',
          path: '/home/dev/.claude/skills',
          sourceKind: 'home',
          providers: ['claude'],
          owner: 'claude',
          exists: true
        }
      ]
    })
    expect(legacy.success).toBe(true)
    if (legacy.success) {
      expect(legacy.data.kind).toBe('full')
      if (legacy.data.kind === 'full') {
        expect(legacy.data.skills).toHaveLength(1)
        expect(legacy.data.skills[0]?.name).toBe('test-skill')
        expect(legacy.data.sources).toHaveLength(1)
      }
    }
  })
})
