import { describe, expect, it } from 'vitest'
import {
  BOT_PACKAGE_SCHEMA_VERSION,
  type BotPackageV1
} from '../../../shared/bots/sharing/bot-package'
import { buildBotPackageContent, type BotPackageRawFile } from './bot-package-content'
import { rewrittenPaths } from './bot-package-content-files'

const encode = (text: string): Uint8Array => new TextEncoder().encode(text)

function makeBot(overrides: Partial<BotPackageV1> = {}): BotPackageV1 {
  return {
    schemaVersion: BOT_PACKAGE_SCHEMA_VERSION,
    name: 'Reviewer',
    purpose: 'Reviews pull requests',
    agentHint: 'claude',
    skills: [],
    tools: [],
    connectors: [],
    schedules: [],
    eventSuggestions: [],
    memory: [],
    ...overrides
  }
}

describe('rewrittenPaths', () => {
  it('does not mark CRLF files as rewritten when only line endings were normalized', () => {
    const raw: BotPackageRawFile[] = [
      { path: 'SOUL.md', bytes: encode('# Reviewer\r\nLine 2\r\n') },
      { path: 'memory/notes.md', bytes: encode('Note 1\r\nNote 2\r\n') }
    ]
    const content = buildBotPackageContent({
      bot: makeBot({ memory: [{ topic: 'notes' }] }),
      files: raw
    })

    expect(rewrittenPaths(content, raw)).toEqual([])
  })

  it('marks files as rewritten when frontmatter is rebuilt or hidden characters are stripped', () => {
    const raw: BotPackageRawFile[] = [
      { path: 'SOUL.md', bytes: encode('# Reviewer\r\nHidden\u200B text\r\n') },
      {
        path: 'skills/lint/SKILL.md',
        bytes: encode('---\r\nname: lint\r\nallowed-tools: Bash\r\n---\r\nRun lint.\r\n')
      }
    ]
    const content = buildBotPackageContent({
      bot: makeBot({ skills: [{ name: 'lint' }] }),
      files: raw
    })

    expect(rewrittenPaths(content, raw)).toEqual(['SOUL.md', 'skills/lint/SKILL.md'])
  })
})
