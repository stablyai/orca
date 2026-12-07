import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { buildAiVaultResumeCommand } from '../../../../shared/ai-vault/resume/ai-vault-resume-command'
import { aiVaultSessionLogFilePath } from '../../../../shared/ai-vault/session-display/ai-vault-session-log-resource'
import { aiVaultSearchHitToSession } from '../../../../renderer/src/components/right-sidebar/ai-vault/search/ai-vault-search-session'
import { SessionSearchEngine } from '../../../ai-vault-search/query/session-search-engine'
import { createSessionSearchService } from '../../../ai-vault-search/session-search-service'
import { SessionSearchStore } from '../../../ai-vault-search/storage/session-search-store'
import { registerSessionSearchIndexConsumer } from '../../../ai-vault-search/indexing/session-search-index-consumer'
import { scanAiVaultSessions } from '../../session-scanner'
import { isolatedScanRoots } from '../../scanner-fixtures/session-scanner-test-fixtures'
import { parseFreehandSessionFile } from './session-scanner-freehand-parser'

const tempDirs: string[] = []

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) {
      rmSync(dir, { recursive: true, force: true })
    }
  }
})

describe('parseFreehandSessionFile', () => {
  it('parses session metadata, model, stripped user prompts, assistant replies, and token totals', async () => {
    const rootDir = makeTempDir('orca-fh-vault-')
    const sessionId = '20261203-130259-972b6d'
    const sessionDir = join(rootDir, sessionId)
    mkdirSync(join(sessionDir, 'log'), { recursive: true })
    mkdirSync(join(sessionDir, '.state'), { recursive: true })

    const sessionPath = join(sessionDir, 'session.json')
    writeFileSync(
      sessionPath,
      JSON.stringify({
        id: sessionId,
        cwd: '/Users/dev/project',
        project: '/Users/dev/project',
        created: '2026-12-03T13:02:59+0800',
        interactive: true,
        title: 'Investigate auth bug'
      })
    )
    writeFileSync(
      join(sessionDir, 'config.json'),
      JSON.stringify({ model: 'gpt-6.1-sol', workdir: '/Users/dev/project' })
    )
    writeFileSync(
      join(sessionDir, '.state', 'meta.json'),
      JSON.stringify({ input_tokens: 1200, output_tokens: 340 })
    )
    writeFileSync(
      join(sessionDir, 'log', 'journal.jsonl'),
      `${[
        JSON.stringify({
          ts: 1796274185.2,
          kind: 'user',
          text: '<context>\n<environment>\ncwd: /Users/dev/project\n</environment>\n</context>\n\nCheck login flow'
        }),
        JSON.stringify({
          ts: 1796274190.5,
          kind: 'model_call',
          model: 'claude-opus-5-5',
          input_tokens: 500,
          output_tokens: 120
        }),
        JSON.stringify({
          ts: 1796274191,
          kind: 'assistant',
          text: 'Found the stale cookie check in auth.ts.'
        })
      ].join('\n')}\n`
    )

    const session = await parseFreehandSessionFile(
      { path: sessionPath, mtimeMs: 1796274191000, modifiedAt: '2026-12-03T05:03:11.000Z' },
      'darwin'
    )
    expect(session).not.toBeNull()
    expect(session?.agent).toBe('freehand')
    expect(session?.sessionId).toBe(sessionId)
    expect(session?.cwd).toBe('/Users/dev/project')
    expect(session?.title).toBe('Investigate auth bug')
    expect(session?.model).toBe('claude-opus-5-5')
    expect(session?.messageCount).toBe(2)
    expect(session?.totalTokens).toBe(1540)
    expect(session?.filePath).toBe(sessionPath)
    expect(aiVaultSessionLogFilePath(session!)).toBe(join(sessionDir, 'log', 'journal.jsonl'))
    expect(session?.previewMessages.map((m) => [m.role, m.text])).toEqual([
      ['user', 'Check login flow'],
      ['assistant', 'Found the stale cookie check in auth.ts.']
    ])

    expect(
      buildAiVaultResumeCommand({
        agent: 'freehand',
        sessionId,
        cwd: '/Users/dev/project',
        platform: 'darwin'
      })
    ).toBe("cd '/Users/dev/project' && freehand --resume '20261203-130259-972b6d'")
  })

  it('skips empty placeholder session directories with no messages or title', async () => {
    const rootDir = makeTempDir('orca-fh-empty-')
    const sessionDir = join(rootDir, '20261203-140000-000000')
    mkdirSync(sessionDir, { recursive: true })
    const sessionPath = join(sessionDir, 'session.json')
    writeFileSync(
      sessionPath,
      JSON.stringify({ id: '20261203-140000-000000', cwd: '/tmp', interactive: true })
    )
    const session = await parseFreehandSessionFile(
      { path: sessionPath, mtimeMs: 1796274200000, modifiedAt: '2026-12-03T05:03:20.000Z' },
      'darwin'
    )
    expect(session).toBeNull()
  })

  it('falls back to messages.json when journal.jsonl contains only model_call entries and resolves log path to messages.json when journal is absent', async () => {
    const rootDir = makeTempDir('orca-fh-fallback-')
    const sessionId = '20261203-141000-abcdef'
    const sessionDir = join(rootDir, sessionId)
    mkdirSync(join(sessionDir, 'log'), { recursive: true })
    const sessionPath = join(sessionDir, 'session.json')
    writeFileSync(
      sessionPath,
      JSON.stringify({ id: sessionId, cwd: '/Users/dev/project', interactive: true })
    )
    writeFileSync(
      join(sessionDir, 'log', 'journal.jsonl'),
      `${JSON.stringify({ ts: 1796274210, kind: 'model_call', model: 'gpt-6.1-sol', input_tokens: 100, output_tokens: 20 })}\n`
    )
    writeFileSync(
      join(sessionDir, 'messages.json'),
      JSON.stringify([{ items: 0, text: 'Fallback prompt from messages.json', time: 1796274205 }])
    )
    const withEmptyJournal = await parseFreehandSessionFile(
      { path: sessionPath, mtimeMs: 1796274210000, modifiedAt: '2026-12-03T05:03:30.000Z' },
      'darwin'
    )
    expect(withEmptyJournal?.title).toBe('Fallback prompt from messages.json')
    expect(withEmptyJournal?.messageCount).toBe(1)
    expect(aiVaultSessionLogFilePath(withEmptyJournal!)).toBe(join(sessionDir, 'messages.json'))

    rmSync(join(sessionDir, 'log', 'journal.jsonl'))
    const messagesOnly = await parseFreehandSessionFile(
      { path: sessionPath, mtimeMs: 1796274210000, modifiedAt: '2026-12-03T05:03:30.000Z' },
      'darwin'
    )
    expect(messagesOnly?.filePath).toBe(sessionPath)
    expect(messagesOnly?.messageCount).toBe(1)
    expect(aiVaultSessionLogFilePath(messagesOnly!)).toBe(join(sessionDir, 'messages.json'))

    // Wrapped messages.json histories ({ items } and { messages }) parse identically to bare lists.
    writeFileSync(
      join(sessionDir, 'messages.json'),
      JSON.stringify({
        items: [{ items: 0, text: 'Wrapped items history prompt', time: 1796274206 }]
      })
    )
    const wrappedItems = await parseFreehandSessionFile(
      { path: sessionPath, mtimeMs: 1796274210000, modifiedAt: '2026-12-03T05:03:30.000Z' },
      'darwin'
    )
    expect(wrappedItems?.title).toBe('Wrapped items history prompt')
    expect(wrappedItems?.messageCount).toBe(1)

    writeFileSync(
      join(sessionDir, 'messages.json'),
      JSON.stringify({
        messages: [{ items: 0, text: 'Wrapped messages history prompt', time: 1796274207 }]
      })
    )
    const wrappedMessages = await parseFreehandSessionFile(
      { path: sessionPath, mtimeMs: 1796274210000, modifiedAt: '2026-12-03T05:03:30.000Z' },
      'darwin'
    )
    expect(wrappedMessages?.title).toBe('Wrapped messages history prompt')
    expect(wrappedMessages?.messageCount).toBe(1)
    // Titled session with neither journal.jsonl nor messages.json hides the log action cleanly.
    rmSync(join(sessionDir, 'messages.json'))
    writeFileSync(
      sessionPath,
      JSON.stringify({
        id: sessionId,
        cwd: '/Users/dev/project',
        interactive: true,
        title: 'Named without transcript'
      })
    )
    const noTranscript = await parseFreehandSessionFile(
      { path: sessionPath, mtimeMs: 1796274210000, modifiedAt: '2026-12-03T05:03:30.000Z' },
      'darwin'
    )
    expect(noTranscript?.title).toBe('Named without transcript')
    expect(aiVaultSessionLogFilePath(noTranscript!)).toBeNull()
  })

  it('propagates non-absence sidecar read errors instead of caching a degraded session', async () => {
    const rootDir = makeTempDir('orca-fh-eisdir-')
    const sessionId = '20261203-142000-eisdir'
    const sessionDir = join(rootDir, sessionId)
    mkdirSync(join(sessionDir, 'log', 'journal.jsonl'), { recursive: true })
    const sessionPath = join(sessionDir, 'session.json')
    writeFileSync(
      sessionPath,
      JSON.stringify({
        id: sessionId,
        cwd: '/Users/dev/project',
        interactive: true,
        title: 'Should fail on EISDIR'
      })
    )
    await expect(
      parseFreehandSessionFile(
        { path: sessionPath, mtimeMs: 1796274210000, modifiedAt: '2026-12-03T05:03:30.000Z' },
        'darwin'
      )
    ).rejects.toThrow()
  })

  it('carries Freehand logFilePath through session search indexing and hit mapping without history hydration', async () => {
    const rootDir = makeTempDir('orca-fh-search-')
    const roots = isolatedScanRoots(rootDir)
    const sessionId = '20261203-143000-search'
    const sessionDir = join(roots.freehandSessionsDir, sessionId)
    mkdirSync(join(sessionDir, 'log'), { recursive: true })
    writeFileSync(
      join(sessionDir, 'session.json'),
      JSON.stringify({
        id: sessionId,
        cwd: '/Users/dev/project',
        interactive: true,
        title: 'Searchable Freehand session'
      })
    )
    writeFileSync(
      join(sessionDir, 'log', 'journal.jsonl'),
      `${JSON.stringify({ ts: 1796274220, kind: 'user', text: 'Investigate freehandsearchneedle bug' })}\n`
    )

    const store = new SessionSearchStore(join(rootDir, 'search.sqlite'))
    const unregister = registerSessionSearchIndexConsumer(store)
    try {
      await scanAiVaultSessions({ ...roots, platform: 'darwin' })
      const service = createSessionSearchService({
        engine: new SessionSearchEngine(store.connection),
        indexer: {
          status: () => ({
            supportedAgents: ['freehand'],
            phase: 'current',
            filesIndexed: 1,
            filesDue: 0,
            filesFailed: 0,
            messagesIndexed: 1,
            degradedRoots: [],
            lastReconcileAt: null,
            lastSweepCompletedAt: null,
            sessionsByAgent: { freehand: 1 }
          }),
          reconcile: async () => {}
        }
      })
      const response = await service.search({ query: 'freehandsearchneedle' })
      expect(response.kind).toBe('results')
      if (response.kind !== 'results') {
        return
      }
      expect(response.hits).toHaveLength(1)
      expect(response.hits[0]?.source.logFilePath).toBe(join(sessionDir, 'log', 'journal.jsonl'))
      const mapped = aiVaultSearchHitToSession(response.hits[0]!, 'local')
      expect(aiVaultSessionLogFilePath(mapped)).toBe(join(sessionDir, 'log', 'journal.jsonl'))
    } finally {
      unregister()
      store.close()
    }
  })
})
