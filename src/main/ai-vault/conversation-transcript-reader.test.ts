import { appendFile, mkdir, mkdtemp, writeFile, rm, utimes } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, describe, expect, it } from 'vitest'
import {
  readConversationTranscript,
  sqliteConversationCandidate
} from './conversation-transcript-reader'

const roots: string[] = []
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

async function transcript(agent: 'claude' | 'codex' | 'cursor', texts: string[]) {
  const root = await mkdtemp(join(tmpdir(), 'orca-conversation-'))
  roots.push(root)
  const sessionId = '12345678-1234-4234-8234-123456789abc'
  const filePath = join(root, `${sessionId}.jsonl`)
  const lines =
    agent === 'codex'
      ? [
          { type: 'session_meta', payload: { id: sessionId, cwd: root } },
          ...texts.map((text, index) => ({
            type: 'response_item',
            payload: {
              type: 'message',
              role: index % 2 ? 'assistant' : 'user',
              content: [{ type: index % 2 ? 'output_text' : 'input_text', text }]
            }
          }))
        ]
      : texts.map((text, index) =>
          agent === 'cursor'
            ? { role: index % 2 ? 'assistant' : 'user', content: text }
            : {
                type: index % 2 ? 'assistant' : 'user',
                sessionId,
                uuid: `message-${index}`,
                message: {
                  role: index % 2 ? 'assistant' : 'user',
                  content: [{ type: 'text', text }]
                }
              }
        )
  await writeFile(filePath, `${lines.map((line) => JSON.stringify(line)).join('\n')}\n`)
  return {
    id: sessionId,
    source: { kind: 'transcript' as const, agent, sessionId, filePath },
    request: { reference: `orca-conversation://reference/${sessionId}?host=local` }
  }
}

async function splitTranscript(provider: 'kiro' | 'kiro-v3' | 'antigravity' | 'muse') {
  const root = await mkdtemp(join(tmpdir(), 'orca-split-ref-'))
  roots.push(root)
  const id = '12345678-1234-4234-8234-123456789abc'
  const sessionId = provider === 'kiro-v3' ? `sess_${id}` : id
  const dir =
    provider === 'antigravity'
      ? join(root, id, '.system_generated', 'logs', 'chunks', 'transcript')
      : join(root, sessionId)
  await mkdir(dir, { recursive: true })
  const files = {
    kiro: [`${id}.json`, `${id}.jsonl`],
    'kiro-v3': ['session.json', 'messages.jsonl'],
    antigravity: ['chunk_1.jsonl', 'chunk_2.jsonl'],
    muse: ['session.jsonl', 'session.jsonl']
  } as const
  const [anchor, log] = files[provider]
  const filePath = join(dir, anchor)
  const record = (text: string) => {
    switch (provider) {
      case 'kiro':
        return { kind: 'Prompt', data: { content: [{ kind: 'text', data: text }] } }
      case 'kiro-v3':
        return { payload: { type: 'user', content: text } }
      case 'antigravity':
        return { source: 'USER', type: 'REQUEST', content: text }
      case 'muse':
        return {
          payload_type: 'runtime.session',
          payload: { event: { kind: 'started', prompt: text } }
        }
    }
  }
  if (anchor !== log) {
    await writeFile(
      filePath,
      provider === 'antigravity' ? `${JSON.stringify(record('intro'))}\n` : '{}'
    )
  }
  const agent = provider === 'kiro-v3' ? 'kiro' : provider
  return {
    log: join(dir, log),
    write: async (...texts: string[]) => {
      const path = join(dir, log)
      await writeFile(path, texts.map((text) => `${JSON.stringify(record(text))}\n`).join(''))
      // An equal-length edit can preserve the file timestamp.
      await utimes(path, 1767225600, 1767225600)
    },
    read: (query: string, cursor?: string) =>
      readConversationTranscript({
        id,
        source: { kind: 'transcript', agent, sessionId, filePath },
        request: {
          reference: `orca-conversation://reference/${id}?host=local`,
          limit: 1,
          query,
          cursor
        }
      })
  }
}

describe('cross-agent source conversation reads', () => {
  it.each(['hermes', 'devin'] as const)('keeps %s SQLite session selectors intact', (agent) => {
    expect(
      sqliteConversationCandidate({
        kind: 'transcript',
        agent,
        sessionId: 'session-123',
        filePath: `/tmp/${agent === 'hermes' ? 'state.db' : 'sessions.db'}#session-123`
      })
    ).toEqual({
      dbPath: `/tmp/${agent === 'hermes' ? 'state.db' : 'sessions.db'}`,
      sessionId: 'session-123'
    })
  })

  it.each(['kiro', 'kiro-v3', 'antigravity'] as const)(
    'rejects stale %s cursors even when the log change adds no readable text',
    async (provider) => {
      const source = await splitTranscript(provider)
      await source.write('match one', 'match two')
      const first = await source.read('match')
      expect(first.messages.map((message) => message.text)).toEqual(['match one'])
      expect(first.nextCursor).not.toBeNull()
      const next = await source.read('match', first.nextCursor!)
      expect(next.messages.map((message) => message.text)).toEqual(['match two'])
      await appendFile(source.log, '{}\n')
      await expect(source.read('match', first.nextCursor!)).rejects.toThrow('changed')
      await source.write('match one', 'match new')
      await expect(source.read('match', first.nextCursor!)).rejects.toThrow('changed')
      expect((await source.read('new')).messages.map((message) => message.text)).toEqual([
        'match new'
      ])
    }
  )

  it.each(['muse', 'kiro', 'kiro-v3'] as const)(
    'warns when an oversized %s record is omitted from search results',
    async (provider) => {
      const source = await splitTranscript(provider)
      await source.write(`omitted ${'x'.repeat(10 * 1024 * 1024)}`, 'retained')
      const page = await source.read('retained')
      expect(page.messages.map((message) => message.text)).toEqual(['retained'])
      expect(page.warnings).toEqual([expect.stringMatching(/skipped.*size limit/i)])
      const missing = await source.read('omitted')
      expect(missing.messages).toEqual([])
      expect(missing.warnings).toEqual(page.warnings)
    }
  )

  it.each(['claude', 'codex', 'cursor'] as const)(
    'reads and searches %s original messages without an index',
    async (agent) => {
      const source = await transcript(agent, ['opening request', 'answer with TARGET', 'unrelated'])
      const result = await readConversationTranscript(source)
      expect(result.messages.map((message) => message.text)).toEqual([
        'opening request',
        'answer with TARGET',
        'unrelated'
      ])
      const found = await readConversationTranscript({
        ...source,
        request: { ...source.request, query: 'target' }
      })
      expect(found.messages.map((message) => message.text)).toEqual(['answer with TARGET'])
    }
  )

  it('reads a message larger than the list/index cap completely', async () => {
    const text = 'long message '.repeat(24000)
    const input = await transcript('cursor', [text])
    const output: string[] = []
    let cursor: string | undefined
    do {
      const page = await readConversationTranscript({
        ...input,
        request: { ...input.request, ...(cursor ? { cursor } : {}) }
      })
      output.push(...page.messages.map((message) => message.text))
      cursor = page.nextCursor ?? undefined
    } while (cursor)
    expect(output.join('')).toBe(text)
  })

  it('keeps both ends of a fixed provider excerpt through appends and rejects edited prefixes', async () => {
    const input = await transcript('cursor', ['outside', 'see repeat then repeat', 'after'])
    const current = await readConversationTranscript({ ...input, scope: { creating: true } })
    expect(current).toMatchObject({ selection: { kind: 'all' }, follow: 'live' })
    const pinned = {
      ...input,
      scope: {
        guard: {
          ...current.guard!,
          follow: 'snapshot' as const,
          selection: { kind: 'excerpt' as const, message: 1, start: 16, end: 22 }
        }
      }
    }
    const scoped = await readConversationTranscript(pinned)
    expect(scoped.messages).toMatchObject([{ messageIndex: 1, textOffset: 16, text: 'repeat' }])
    await appendFile(
      input.source.filePath,
      `${JSON.stringify({ role: 'assistant', content: 'another repeat' })}\n`
    )
    const live = await readConversationTranscript({ ...input, scope: { guard: current.guard } })
    expect(live.messages.at(-1)?.text).toBe('another repeat')
    const found = await readConversationTranscript({
      ...pinned,
      request: { ...input.request, query: 'repeat', fromMessage: 0 }
    })
    expect(found.messages.map((m) => m.text)).toEqual(['repeat'])
    expect(found.version).toBe(scoped.version)
    expect(
      (
        await readConversationTranscript({
          ...pinned,
          request: { ...input.request, query: 'then' }
        })
      ).messages
    ).toEqual([])
    await writeFile(input.source.filePath, '{"role":"user","content":"replaced"}\n')
    await expect(readConversationTranscript(pinned)).rejects.toThrow('changed')
  })

  it('refuses a source whose identity no longer matches', async () => {
    const input = await transcript('cursor', ['content'])
    await expect(
      readConversationTranscript({
        ...input,
        source: { ...input.source, sessionId: 'different-session' }
      })
    ).rejects.toThrow('no longer matches')
  })
})
