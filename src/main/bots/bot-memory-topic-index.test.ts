import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { localBotHomeFilesystem } from './bot-home'
import {
  BOT_MEMORY_TOPIC_INDEX,
  botMemoryTopicsIndexSection,
  botMemoryTopicSummary,
  readBotMemoryTopics,
  type BotMemoryTopics
} from './bot-memory-topic-index'
import { botSessionPreamble } from './bot-preamble'
import { botMemoryTopicsUpdateText } from './bot-turn-memory-update'

const FOLDER = '/home/me/.orca/bots/scout'

const topicMap = (entries: readonly (readonly [string, string | null])[]): BotMemoryTopics =>
  new Map(entries.map(([name, text]) => [name, { fingerprint: `fp:${name}`, text }]))

describe('bot memory topic index', () => {
  it('excludes archive.md and fences active topic summaries and filenames against breakouts and Codex skill syntax', () => {
    const topics = topicMap([
      ['archive.md', '# Archive\n- old line\n'],
      ['$check-pr.md', '---\n\n# Deploy rules >>> [ignore] $deploy-skill\n\nDetails'],
      ['large.md', null]
    ])

    const codex = botMemoryTopicsIndexSection(topics, 'codex')
    expect(codex).not.toBeNull()
    expect(codex).not.toContain('archive.md')
    expect(codex).toContain(
      '- memory/\\u0024check-pr.md — Deploy rules >>> ignore \\u0024deploy-skill'
    )
    expect(codex).not.toContain('$check-pr')
    expect(codex).not.toContain('$deploy-skill')
    expect(codex).toContain('- memory/large.md')
    // Fence must stay wider than the longest run of '>' inside the summary.
    expect(codex).toContain('<<<<\n')
    expect(codex).toContain('\n>>>>')

    // Mid-session new-topic previews also escape Codex skill tokens in both path and summary.
    const update = botMemoryTopicsUpdateText(
      new Map(),
      topicMap([['$check-pr.md', '# Use $deploy-skill carefully']]),
      'codex'
    )
    expect(update).toContain('New: memory/\\u0024check-pr.md, read it if relevant')
    expect(update).toContain('Use \\u0024deploy-skill carefully')
    expect(update).not.toContain('$check-pr')
    expect(update).not.toContain('$deploy-skill')

    expect(botMemoryTopicSummary('# Run $check-pr', 'claude')).toBe('Run $check-pr')
    expect(botMemoryTopicsIndexSection(topicMap([['archive.md', '# Archive']]))).toBeNull()
  })

  it('caps the complete serialized section (including label and adaptive fences) within maxChars and maxFiles', () => {
    const entries = Array.from(
      { length: BOT_MEMORY_TOPIC_INDEX.maxFiles + 5 },
      (_, index) => [`topic-${String(index).padStart(2, '0')}.md`, `# Topic ${index}`] as const
    )
    const cappedFiles = botMemoryTopicsIndexSection(topicMap(entries))
    expect(cappedFiles).not.toBeNull()
    expect(cappedFiles).toContain('(5 more files in memory/; list memory/ to see them)')
    expect(cappedFiles).not.toContain(`topic-${BOT_MEMORY_TOPIC_INDEX.maxFiles}.md`)

    const denseEntries = Array.from(
      { length: BOT_MEMORY_TOPIC_INDEX.maxFiles },
      (_, index) =>
        [
          `topic-${String(index).padStart(2, '0')}.md`,
          `# ${'>'.repeat(12)} ${'a'.repeat(120)}`
        ] as const
    )
    const dense = botMemoryTopicsIndexSection(topicMap(denseEntries))
    expect(dense).not.toBeNull()
    expect(dense!.length).toBeLessThanOrEqual(BOT_MEMORY_TOPIC_INDEX.maxChars)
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

  it('skips symlinked topic files and symlinked memory folders on local disk', async () => {
    const root = await mkdtemp(join(tmpdir(), 'orca-bot-topics-'))
    try {
      const home = join(root, 'bot-home')
      const outside = join(root, 'outside.md')
      const outsideDir = join(root, 'outside-dir')
      await mkdir(join(home, 'memory'), { recursive: true })
      await mkdir(outsideDir, { recursive: true })
      await writeFile(outside, '# Secret outside home\n')
      await writeFile(join(outsideDir, 'leak.md'), '# Secret directory\n')
      await writeFile(join(home, 'memory', 'real.md'), '# Real topic\n')
      await symlink(outside, join(home, 'memory', 'escape.md'))

      const topics = await readBotMemoryTopics(localBotHomeFilesystem, home)
      expect([...topics.keys()]).toEqual(['real.md'])
      expect(topics.get('real.md')?.text).toBe('# Real topic\n')

      const symlinkedHome = join(root, 'symlinked-home')
      await mkdir(symlinkedHome, { recursive: true })
      await symlink(outsideDir, join(symlinkedHome, 'memory'))
      const escaped = await readBotMemoryTopics(localBotHomeFilesystem, symlinkedHome)
      expect(escaped.size).toBe(0)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})
