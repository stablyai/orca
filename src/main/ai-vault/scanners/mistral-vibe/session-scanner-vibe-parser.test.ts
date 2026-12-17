import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { AiVaultScanIssueError } from '../../parsing/session-scan-issues'
import { AI_VAULT_SCAN_CANCELLED_MESSAGE } from '../../../../shared/ai-vault/contracts/ai-vault-types'
import { parseVibeSessionFile } from './session-scanner-vibe-parser'

let dir = ''
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'vibe-parser-'))
})
afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

const writeSession = async (shortId: string, lines: string[], meta: string | null) => {
  const sessionDir = join(dir, `session_20260101_120000_${shortId}`)
  await mkdir(sessionDir, { recursive: true })
  const file = join(sessionDir, 'messages.jsonl')
  await writeFile(file, lines.length > 0 ? `${lines.join('\n')}\n` : '')
  if (meta !== null) {
    await writeFile(join(sessionDir, 'meta.json'), meta)
  }
  return { path: file, mtimeMs: 1, modifiedAt: '2026-01-01T00:00:00.000Z' }
}

it('reads the full session id, title, cwd, model and tokens from meta.json', async () => {
  const file = await writeSession(
    'abcd1234',
    [
      JSON.stringify({ role: 'user', content: 'hello vibe', message_id: 'm1' }),
      JSON.stringify({ role: 'assistant', content: 'hi', message_id: 'm2' })
    ],
    JSON.stringify({
      session_id: 'full-uuid-1234',
      title: 'My session',
      environment: { working_directory: '/repo' },
      git_branch: 'main',
      config: { active_model: 'devstral' },
      stats: { session_total_llm_tokens: 42 },
      start_time: '2026-01-01T00:00:00.000Z',
      end_time: '2026-01-01T00:01:00.000Z'
    })
  )
  const session = await parseVibeSessionFile(file, 'linux')
  expect(session?.sessionId).toBe('full-uuid-1234')
  expect(session?.title).toBe('My session')
  expect(session?.cwd).toBe('/repo')
  expect(session?.branch).toBe('main')
  expect(session?.model).toBe('devstral')
  expect(session?.totalTokens).toBe(42)
  expect(session?.messageCount).toBe(2)
})

it('falls back to the directory-derived short id when meta.json is missing', async () => {
  const file = await writeSession(
    'abcd1234',
    [JSON.stringify({ role: 'user', content: 'hi' })],
    null
  )
  const session = await parseVibeSessionFile(file, 'linux')
  expect(session?.sessionId).toBe('abcd1234')
})

it('records a scan issue for an unparseable meta.json instead of caching a metadata-free session', async () => {
  const file = await writeSession(
    'abcd1234',
    [JSON.stringify({ role: 'user', content: 'hi' })],
    '{not json'
  )
  await expect(parseVibeSessionFile(file, 'linux')).rejects.toBeInstanceOf(AiVaultScanIssueError)
})

it('skips malformed jsonl lines and decodes tool_calls, keeping raw arguments on bad json', async () => {
  const file = await writeSession(
    'abcd1234',
    [
      'not json',
      JSON.stringify({ role: 'user', content: 'run it' }),
      JSON.stringify({
        role: 'assistant',
        content: null,
        tool_calls: [
          { id: 't1', function: { name: 'shell', arguments: '{"command":"ls"}' } },
          { function: { name: 'read', arguments: '{bad json' } }
        ]
      })
    ],
    JSON.stringify({ session_id: 'full-1' })
  )
  const pushed: { role: string; text: string }[] = []
  const sink = {
    active: true,
    push: (message: { role: string; text: string }) => {
      pushed.push(message)
    }
  }
  const session = await parseVibeSessionFile(file, 'linux', sink)
  expect(session?.sessionId).toBe('full-1')
  // The malformed line is skipped, so only the two parseable records count.
  expect(session?.messageCount).toBe(2)
  // Each tool_call becomes a tool message carrying the tool name and its decoded arguments.
  const toolTexts = pushed.filter((m) => m.role === 'tool').map((m) => m.text)
  expect(toolTexts).toContain('shell: ls')
  expect(toolTexts.some((t) => t.startsWith('read'))).toBe(true)
})

it('maps a tool role record to a tool message', async () => {
  const file = await writeSession(
    'abcd1234',
    [
      JSON.stringify({ role: 'user', content: 'run it' }),
      JSON.stringify({ role: 'tool', content: 'file contents here' })
    ],
    JSON.stringify({ session_id: 'full-1' })
  )
  const pushed: { role: string; text: string }[] = []
  const sink = { active: true, push: (m: { role: string; text: string }) => pushed.push(m) }
  await parseVibeSessionFile(file, 'linux', sink)
  expect(pushed.some((m) => m.role === 'tool' && m.text.includes('file contents here'))).toBe(true)
})

it('returns null when even the directory name carries no session id', async () => {
  const sessionDir = join(dir, 'not-a-session-dir')
  await mkdir(sessionDir, { recursive: true })
  const file = join(sessionDir, 'messages.jsonl')
  await writeFile(file, `${JSON.stringify({ role: 'user', content: 'hi' })}\n`)
  const session = await parseVibeSessionFile(
    { path: file, mtimeMs: 1, modifiedAt: '2026-01-01T00:00:00.000Z' },
    'linux'
  )
  expect(session).toBeNull()
})

it('falls back to the first user prompt as title when meta.json has none', async () => {
  const file = await writeSession(
    'abcd1234',
    [JSON.stringify({ role: 'user', content: 'please fix the login bug' })],
    JSON.stringify({ session_id: 'full-9' })
  )
  const session = await parseVibeSessionFile(file, 'linux')
  expect(session?.title).toBe('please fix the login bug')
})

it('ignores out-of-range meta.json timestamps instead of throwing', async () => {
  const file = await writeSession(
    'abcd1234',
    [JSON.stringify({ role: 'user', content: 'hi' })],
    JSON.stringify({ session_id: 'full-2', start_time: 1e300, end_time: 8.7e15 })
  )
  const session = await parseVibeSessionFile(file, 'linux')
  expect(session?.sessionId).toBe('full-2')
  expect(session?.createdAt).toBeNull()
  expect(session?.updatedAt).toBeNull()
})

it('propagates scan cancellation', async () => {
  const file = await writeSession(
    'abcd1234',
    [JSON.stringify({ role: 'user', content: 'hi' })],
    null
  )
  const controller = new AbortController()
  controller.abort(new Error('scan stopped'))
  await expect(parseVibeSessionFile(file, 'linux', undefined, controller.signal)).rejects.toThrow()
})

it('propagates scan cancellation mid-stream, between transcript lines', async () => {
  const lines = Array.from({ length: 100 }, (_, i) =>
    JSON.stringify({ role: 'user', content: `m${i}` })
  )
  const file = await writeSession('abcd1234', lines, null)
  const controller = new AbortController()
  const sink = {
    active: true,
    push: () => undefined,
    drain: () => {
      controller.abort(new Error('scan stopped'))
      return Promise.resolve()
    }
  }
  await expect(parseVibeSessionFile(file, 'linux', sink, controller.signal)).rejects.toThrow(
    AI_VAULT_SCAN_CANCELLED_MESSAGE
  )
})

it('keeps pre-2001 meta timestamps in milliseconds instead of re-scaling them', async () => {
  const file = await writeSession(
    'abcd1234',
    [JSON.stringify({ role: 'user', content: 'hi' })],
    JSON.stringify({
      session_id: 'full-3',
      start_time: '1970-01-01T00:00:01.000Z',
      end_time: '1970-01-01T00:00:02.000Z'
    })
  )
  const session = await parseVibeSessionFile(file, 'linux')
  // 1000 ms is a second, not a millisecond count to scale again.
  expect(session?.createdAt).toBe('1970-01-01T00:00:01.000Z')
  expect(session?.updatedAt).toBe('1970-01-01T00:00:02.000Z')
})
