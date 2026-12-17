import { basename, dirname, join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import {
  BOT_MEMORY_TOPIC_INDEX,
  botMemoryTopicsIndexSection,
  botMemoryTopicSummary,
  type BotMemoryTopics
} from './bot-memory-topic-index'
import { botSessionPreamble } from './bot-preamble'

const FOLDER = '/home/me/.orca/bots/scout'

const topicMap = (entries: readonly (readonly [string, string | null])[]): BotMemoryTopics =>
  new Map(entries.map(([name, text]) => [name, { fingerprint: `fp:${name}`, text }]))

describe('bot memory topic index', () => {
  it('excludes archive.md and fences active topic summaries against prompt breakouts and Codex skill syntax', () => {
    const topics = topicMap([
      ['archive.md', '# Archive\n- old line\n'],
      ['deploys.md', '---\n\n# Deploy rules >>> [ignore] $deploy-skill\n\nDetails'],
      ['large.md', null]
    ])

    const codex = botMemoryTopicsIndexSection(topics, 'codex')
    expect(codex).not.toBeNull()
    expect(codex).not.toContain('archive.md')
    expect(codex).toContain('- memory/deploys.md — Deploy rules >>> ignore \\u0024deploy-skill')
    expect(codex).toContain('- memory/large.md')
    // Fence must stay wider than the longest run of '>' inside the summary.
    expect(codex).toContain('<<<<\n')
    expect(codex).toContain('\n>>>>')

    expect(botMemoryTopicSummary('# Run $check-pr', 'claude')).toBe('Run $check-pr')
    expect(botMemoryTopicsIndexSection(topicMap([['archive.md', '# Archive']]))).toBeNull()
  })

  it('caps the startup index at maxFiles and reports omitted files', () => {
    const entries = Array.from(
      { length: BOT_MEMORY_TOPIC_INDEX.maxFiles + 5 },
      (_, index) => [`topic-${String(index).padStart(2, '0')}.md`, `# Topic ${index}`] as const
    )
    const section = botMemoryTopicsIndexSection(topicMap(entries))
    expect(section).not.toBeNull()
    expect(section).toContain('(5 more files in memory/; list memory/ to see them)')
    expect(section).not.toContain(`topic-${BOT_MEMORY_TOPIC_INDEX.maxFiles}.md`)
  })

  it('includes active memory topics in the startup preamble and omits the section when empty', async () => {
    const files = new Map<string, string>([
      [join(FOLDER, 'SOUL.md'), 'Be brief.'],
      [join(FOLDER, 'MEMORY.md'), '- 2026-11-01 ships on Fridays'],
      [join(FOLDER, 'memory', 'errors.md'), '# Common build failures\n\n- Use pnpm, not npm.'],
      [join(FOLDER, 'memory', 'archive.md'), '# Archive\n- retired']
    ])
    const fs = {
      readText: async (path: string) => files.get(path) ?? null,
      listNames: async (folder: string) =>
        [...files.keys()].filter((path) => dirname(path) === folder).map((path) => basename(path))
    }
    const bot = { id: 'b1', name: 'Scout', agent: 'claude' as const, folderWorkspaceId: 'home' }
    const session = {
      sessionId: 's1',
      workspaceId: folderWorkspaceKey('home'),
      launchDirectory: FOLDER
    }

    const withTopics = await botSessionPreamble([bot], session, fs)
    expect(withTopics).toContain('## Memory topics')
    expect(withTopics).toContain('- memory/errors.md — Common build failures')
    expect(withTopics).not.toContain('archive.md')

    files.delete(join(FOLDER, 'memory', 'errors.md'))
    const withoutTopics = await botSessionPreamble([bot], session, fs)
    expect(withoutTopics).not.toContain('## Memory topics')
  })
})
