import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { AI_VAULT_SCOPE_CWD_SOURCES } from '../../scope/session-scope-cwd'
import { parseGeminiJsonlSessionLines } from './session-scanner-gemini-parsers'

const context = [
  '<session_context>',
  'This is the Gemini CLI. We are setting up the context for our chat.',
  '- **Workspace Directories:**',
  '  - /work/repo',
  '- **Directory Structure:**',
  '</session_context>'
].join('\r\n')

const lines = [
  { sessionId: 's1', startTime: '2026-12-04T22:41:48.989Z', kind: 'main' },
  { id: 'a', timestamp: '2026-12-04T22:41:48.989Z', type: 'user', content: [{ text: context }] },
  {
    id: 'b',
    timestamp: '2026-12-04T22:41:53.037Z',
    type: 'user',
    content: [{ text: 'fix the build' }]
  },
  // Gemini rewrites a reply under its id as its tool calls progress.
  {
    id: 'c',
    timestamp: '2026-12-04T22:41:53.109Z',
    type: 'gemini',
    content: '',
    tokens: { total: 9 }
  },
  {
    id: 'c',
    timestamp: '2026-12-04T22:41:54.109Z',
    type: 'gemini',
    content: 'Done.',
    tokens: { total: 15 }
  }
].map((line) => JSON.stringify(line))

describe('Gemini JSONL sessions', () => {
  it("reads the workspace from Gemini's opening context and counts each message once", async () => {
    const session = await parseGeminiJsonlSessionLines({
      file: {
        path: '/h/.gemini/tmp/repo/chats/session-2026-12-04T22-41-s1.jsonl',
        mtimeMs: 1,
        modifiedAt: '2026-12-04T22:41:53.109Z'
      },
      lines,
      platform: 'darwin'
    })
    expect(session).toMatchObject({
      cwd: '/work/repo',
      title: 'fix the build',
      messageCount: 2,
      totalTokens: 15
    })
    expect(session?.previewMessages.map((message) => message.text)).toEqual([
      'fix the build',
      'Done.'
    ])
  })

  it('advances session recency when the latest reply is rewritten', async () => {
    const session = await parseGeminiJsonlSessionLines({
      file: {
        path: '/h/.gemini/tmp/repo/chats/session-2026-12-04T22-41-s1.jsonl',
        mtimeMs: 1,
        modifiedAt: '2026-12-04T22:41:54.109Z'
      },
      lines,
      platform: 'darwin'
    })

    expect(session?.updatedAt).toBe('2026-12-04T22:41:54.109Z')
    expect(session?.messageCount).toBe(2)
    expect(session?.totalTokens).toBe(15)
  })

  it('places a session in its workspace from the opening records alone', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'gemini-scope-'))
    try {
      const path = join(dir, 'session-2026-12-04T22-41-s1.jsonl')
      await writeFile(path, `${lines.join('\n')}\n`)
      const source = AI_VAULT_SCOPE_CWD_SOURCES.gemini
      expect(source.kind).toBe('read')
      const read =
        source.kind === 'read'
          ? await source.readCwd({
              agent: 'gemini',
              file: { path, mtimeMs: 1, modifiedAt: '2026-12-04T22:41:53.109Z' },
              codexHome: null
            })
          : null
      expect(read).toEqual({ cwd: '/work/repo' })
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})
