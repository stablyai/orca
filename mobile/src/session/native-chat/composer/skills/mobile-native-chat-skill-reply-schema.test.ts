import { describe, expect, it } from 'vitest'
import { skillDiscoveryReplySchema } from './mobile-native-chat-skill-reply-schema'

describe('skillDiscoveryReplySchema', () => {
  it('accepts legacy full replies, compact replies, and unchanged snapshot replies', () => {
    const unchanged = skillDiscoveryReplySchema.safeParse({
      unchanged: true,
      snapshotId: 'abc123'
    })
    expect(unchanged.success).toBe(true)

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
  })
})
