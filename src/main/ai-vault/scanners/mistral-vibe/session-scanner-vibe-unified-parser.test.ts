import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { gzipSync } from 'node:zlib'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { AiVaultScanIssueError } from '../../parsing/session-scan-issues'
import { parseVibeUnifiedSessionFile } from './session-scanner-vibe-unified-parser'

let root = ''
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'vibe-unified-'))
})
afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

const [PLAIN, GZIPPED] = ['a'.repeat(64), 'b'.repeat(64)]
const message = (id: string, role: string, text: string) => ({
  id,
  type: 'message',
  role,
  content: [{ type: 'text', text }],
  createdAt: 1_790_000_000_000
})

async function writeSession(
  overrides: { minor?: number; chunks?: string[]; journal?: object[] } = {}
) {
  const dir = join(root, 'unified', 'sess-1')
  const put = async (path: string, data: unknown) => {
    await mkdir(dirname(join(dir, path)), { recursive: true })
    await writeFile(
      join(dir, path),
      typeof data === 'string' || Buffer.isBuffer(data) ? data : JSON.stringify(data)
    )
  }
  await put('meta.json', {
    session_id: 'sess-1',
    title: null,
    environment: { working_directory: '/repo' },
    config: { active_model: 'mistral-large-4-0' }
  })
  await put('CURRENT', {
    generation: '0000000000000007',
    store_format: 'mistral.vibe.unified-session-store/v1',
    store_format_minor: overrides.minor ?? 11
  })
  await put('generations/0000000000000007/manifest.json', {
    projection_state: { chunks: overrides.chunks ?? [PLAIN, GZIPPED] },
    recovery_journal_segment: { first_sequence: 8, path: 'journal/0000000000000008.jsonl' }
  })
  await put('generations/0000000000000007/projection-state.json', {
    snapshot: { history: { entries: [] }, session: { tokenUsage: { totalTokens: 42 } } }
  })
  await put(`chunks/${PLAIN}.json`, [message('1', 'user', 'first prompt')])
  await put(
    `chunks/${GZIPPED}.json.gz`,
    gzipSync(JSON.stringify([message('2', 'assistant', 'draft'), message('3', 'user', 'dropped')]))
  )
  const lines = (overrides.journal ?? []).map((op) =>
    JSON.stringify({ type: 'projection_delta', payload: { delta: [op] } })
  )
  // A crash can leave a torn last line.
  await put(
    'journal/0000000000000008.jsonl',
    [...lines, '{"type":"projection_delta","pay'].join('\n')
  )
  return { path: join(dir, 'meta.json'), mtimeMs: 1, modifiedAt: '2026-01-01T00:00:00.000Z' }
}

it('reads plain and gzip chunks in manifest order', async () => {
  const session = await parseVibeUnifiedSessionFile(await writeSession(), 'linux')
  expect(session).toMatchObject({
    sessionId: 'sess-1',
    title: 'first prompt',
    cwd: '/repo',
    model: 'mistral-large-4-0',
    totalTokens: 42,
    messageCount: 3
  })
  expect(session?.previewMessages.map(({ text }) => text)).toEqual([
    'first prompt',
    'draft',
    'dropped'
  ])
})

it('replays the journal over the snapshot', async () => {
  const file = await writeSession({
    journal: [
      { op: 'replace_entry', id: '2', entry: message('2', 'assistant', 'final') },
      { op: 'remove_entry', id: '3' },
      { op: 'append_entry', entry: message('4', 'user', 'next') },
      { op: 'set_envelope', state: { session: { tokenUsage: { totalTokens: 99 } } } }
    ]
  })
  const session = await parseVibeUnifiedSessionFile(file, 'linux')
  expect(session?.previewMessages.map(({ text }) => text)).toEqual([
    'first prompt',
    'final',
    'next'
  ])
  expect(session?.totalTokens).toBe(99)
})

it.each([
  ['a store newer than it can read', { minor: 12 }],
  ['a chunk name that leaves the session folder', { chunks: ['../../../../etc/passwd'] }]
])('refuses %s', async (_name, overrides) => {
  const file = await writeSession(overrides)
  await expect(parseVibeUnifiedSessionFile(file, 'linux')).rejects.toBeInstanceOf(
    AiVaultScanIssueError
  )
})
