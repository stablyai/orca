import { describe, expect, it } from 'vitest'
import {
  BOT_PACKAGE_SCHEMA_VERSION,
  type BotPackageV1
} from '../../../shared/bots/sharing/bot-package'
import { buildBotPackageContent } from './bot-package-content'
import { availableParts } from './bot-share-available'
import type { BotShareable } from './bot-share-sources'

const encode = (text: string): Uint8Array => new TextEncoder().encode(text)

function buildFixture(skillMd: string, fallbackDescription = 'Fallback description') {
  const bot: BotPackageV1 = {
    schemaVersion: BOT_PACKAGE_SCHEMA_VERSION,
    name: 'Reviewer',
    purpose: 'Reviews pull requests',
    agentHint: 'claude',
    skills: [{ name: 'review-pr' }],
    tools: [],
    connectors: [],
    schedules: [],
    eventSuggestions: [],
    memory: []
  }
  const shareable: BotShareable = {
    soul: '# Reviewer\n',
    purpose: 'Reviews pull requests',
    avatar: undefined,
    avatarImage: null,
    skills: [
      {
        name: 'review-pr',
        description: fallbackDescription,
        directory: '/tmp/skills/review-pr',
        homePath: 'skills/review-pr'
      }
    ],
    tools: [],
    schedules: [],
    eventSuggestions: [],
    memory: [],
    leftOut: [],
    connectors: []
  }
  const content = buildBotPackageContent({
    bot,
    files: [
      { path: 'SOUL.md', bytes: encode('# Reviewer\n') },
      { path: 'skills/review-pr/SKILL.md', bytes: encode(skillMd) }
    ]
  })
  return { shareable, content }
}

describe('availableParts', () => {
  it('decodes YAML-quoted descriptions with colons and quotes from rebuilt SKILL.md', async () => {
    const withBothQuotes = buildFixture(
      '---\nname: review-pr\ndescription: "Fix user\'s \\"draft\\" PR: run lint"\n---\nBody.\n'
    )
    const doubleQuoted = await availableParts(withBothQuotes.shareable, withBothQuotes.content)
    expect(doubleQuoted.skills[0]?.description).toBe('Fix user\'s "draft" PR: run lint')

    const withColonAndDoubleQuotes = buildFixture(
      '---\nname: review-pr\ndescription: \'Review "draft" PRs: check tests\'\n---\nBody.\n'
    )
    const singleQuoted = await availableParts(
      withColonAndDoubleQuotes.shareable,
      withColonAndDoubleQuotes.content
    )
    expect(singleQuoted.skills[0]?.description).toBe('Review "draft" PRs: check tests')
  })

  it('keeps plain unquoted descriptions and strips hidden characters', async () => {
    const plain = buildFixture(
      '---\nname: review-pr\ndescription: How\u200B release notes read\n---\nBody.\n'
    )
    const available = await availableParts(plain.shareable, plain.content)
    expect(available.skills[0]?.description).toBe('How release notes read')
  })

  it('falls back to the shareable skill description when rebuilt SKILL.md omits description', async () => {
    const withoutDescription = buildFixture('---\nname: review-pr\n---\nBody.\n', 'Local summary')
    const available = await availableParts(
      withoutDescription.shareable,
      withoutDescription.content
    )
    expect(available.skills[0]?.description).toBe('Local summary')
  })
})
