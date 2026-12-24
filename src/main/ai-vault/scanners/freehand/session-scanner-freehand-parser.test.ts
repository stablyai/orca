import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { buildAiVaultResumeCommand } from '../../../../shared/ai-vault/resume/ai-vault-resume-command'
import { buildAiVaultForkStartup } from '../../../../shared/ai-vault/resume/ai-vault-resume-startup'
import { aiVaultSessionLogFilePath } from '../../../../shared/ai-vault/session-display/ai-vault-session-log-resource'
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
    } finally {
      unregister()
      store.close()
    }
  })

  it('falls back to transcript.json (Freehand 0.1.6+) when journal.jsonl has no usable messages', async () => {
    const rootDir = makeTempDir('orca-fh-transcript-')
    const sessionId = '20261222-110429-cdbc78'
    const sessionDir = join(rootDir, sessionId)
    mkdirSync(join(sessionDir, 'log'), { recursive: true })
    const sessionPath = join(sessionDir, 'session.json')
    writeFileSync(
      sessionPath,
      JSON.stringify({
        id: sessionId,
        cwd: '/Users/dev/project',
        created: '2026-12-22T11:04:29+0800',
        interactive: true
      })
    )
    writeFileSync(
      join(sessionDir, 'log', 'journal.jsonl'),
      `${JSON.stringify({ ts: 1797908707.2, kind: 'model_call', model: 'gpt-5.4', input_tokens: 100, output_tokens: 40 })}
`
    )
    writeFileSync(
      join(sessionDir, 'transcript.json'),
      JSON.stringify({
        items: [
          {
            type: 'message',
            role: 'user',
            content: [
              {
                type: 'input_text',
                text: '<context>\n<environment>cwd: /Users/dev/project</environment>\n</context>\n\nAudit Freehand 0.1.6 transcript fallback'
              }
            ]
          },
          {
            type: 'function_call',
            name: 'bash',
            arguments: '{"command":"ls"}'
          },
          {
            type: 'message',
            role: 'assistant',
            content: [{ type: 'output_text', text: 'Verified transcript.json parsing cleanly.' }]
          }
        ]
      })
    )

    const session = await parseFreehandSessionFile(
      { path: sessionPath, mtimeMs: 1797908708000, modifiedAt: '2026-12-22T03:05:08.000Z' },
      'darwin'
    )
    expect(session).not.toBeNull()
    expect(session?.title).toBe('Audit Freehand 0.1.6 transcript fallback')
    expect(session?.model).toBe('gpt-5.4')
    expect(session?.messageCount).toBe(2)
    expect(session?.totalTokens).toBe(140)
    expect(session?.logFilePath).toBe(join(sessionDir, 'transcript.json'))
    expect(aiVaultSessionLogFilePath(session!)).toBe(join(sessionDir, 'transcript.json'))
  })

  it('invalidates cached placeholder and metadata when fallback sidecars appear, change, or disappear', async () => {
    const rootDir = makeTempDir('orca-fh-sidecar-cache-')
    const roots = isolatedScanRoots(rootDir)
    const sessionId = '20261222-120000-cache1'
    const sessionDir = join(roots.freehandSessionsDir, sessionId)
    mkdirSync(sessionDir, { recursive: true })
    writeFileSync(
      join(sessionDir, 'session.json'),
      JSON.stringify({
        id: sessionId,
        cwd: '/Users/dev/project',
        created: '2026-12-22T12:00:00Z',
        interactive: true
      })
    )

    // 1. Initial scan sees only an empty placeholder manifest (caches null).
    const first = await scanAiVaultSessions({ ...roots, platform: 'darwin' })
    expect(first.sessions.filter((s) => s.agent === 'freehand')).toHaveLength(0)

    // 2. transcript.json arrives without modifying session.json -> cache must invalidate.
    const transcriptPath = join(sessionDir, 'transcript.json')
    writeFileSync(
      transcriptPath,
      JSON.stringify({
        items: [
          {
            type: 'message',
            role: 'user',
            content: [{ type: 'input_text', text: 'Late transcript prompt' }]
          },
          {
            type: 'message',
            role: 'assistant',
            content: [{ type: 'output_text', text: 'Late transcript reply' }]
          }
        ]
      })
    )
    const second = await scanAiVaultSessions({ ...roots, platform: 'darwin' })
    const secondFreehand = second.sessions.filter((s) => s.agent === 'freehand')
    expect(secondFreehand).toHaveLength(1)
    expect(secondFreehand[0]?.title).toBe('Late transcript prompt')
    expect(secondFreehand[0]?.model).toBeNull()

    // 3. config.json arrives with model metadata -> cache must refresh model.
    writeFileSync(join(sessionDir, 'config.json'), JSON.stringify({ model: 'gpt-5.4' }))
    const third = await scanAiVaultSessions({ ...roots, platform: 'darwin' })
    const thirdFreehand = third.sessions.filter((s) => s.agent === 'freehand')
    expect(thirdFreehand).toHaveLength(1)
    expect(thirdFreehand[0]?.model).toBe('gpt-5.4')

    // 4. transcript.json is removed -> cache returns to empty placeholder.
    rmSync(transcriptPath)
    const fourth = await scanAiVaultSessions({ ...roots, platform: 'darwin' })
    expect(fourth.sessions.filter((s) => s.agent === 'freehand')).toHaveLength(0)
  })

  it('pins relocated FREEHAND_HOME in AI Vault resume commands', () => {
    const relocated = buildAiVaultResumeCommand({
      agent: 'freehand',
      sessionId: '20261222-120000-reloc1',
      cwd: '/Users/dev/project',
      platform: 'darwin',
      resumeFilePath: '/opt/custom-freehand/sessions/20261222-120000-reloc1/session.json'
    })
    expect(relocated).toContain("FREEHAND_HOME='/opt/custom-freehand'")
    expect(relocated).toContain("freehand --resume '20261222-120000-reloc1'")
  })

  it('pins relocated source FREEHAND_HOME on AI Vault fork even when launch settings select another profile', () => {
    const posixFork = buildAiVaultForkStartup({
      session: {
        agent: 'freehand',
        sessionId: '20261222-120000-reloc1',
        cwd: '/Users/dev/project',
        codexHome: null,
        filePath: '/opt/custom-freehand/sessions/20261222-120000-reloc1/session.json'
      },
      host: { platform: 'darwin', codexHome: null, liveShell: 'posix' },
      settings: { agentDefaultEnv: { freehand: { FREEHAND_HOME: '/opt/other-profile' } } }
    })
    expect(posixFork?.env?.FREEHAND_HOME).toBe('/opt/custom-freehand')
    expect(posixFork?.command).toContain("FREEHAND_HOME='/opt/custom-freehand'")
    expect(posixFork?.command).toContain('--fork')

    const psFork = buildAiVaultForkStartup({
      session: {
        agent: 'freehand',
        sessionId: '20261222-120000-reloc1',
        cwd: 'C:\\Users\\dev\\project',
        codexHome: null,
        filePath: 'C:\\custom-freehand\\sessions\\20261222-120000-reloc1\\session.json'
      },
      host: { platform: 'win32', codexHome: null, liveShell: 'powershell' },
      settings: { agentDefaultEnv: { freehand: { freehand_home: 'C:\\other-profile' } } }
    })
    expect(psFork?.env?.FREEHAND_HOME).toBe('C:\\custom-freehand')
    expect(psFork?.env?.freehand_home).toBeUndefined()
    expect(psFork?.launchConfig?.agentEnv?.freehand_home).toBeUndefined()
    expect(psFork?.command).toContain("$env:FREEHAND_HOME='C:\\custom-freehand'")
    expect(psFork?.command).toContain('--fork')
  })
})
