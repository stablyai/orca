import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { prepareLegacyTranscriptImport } from './journal-legacy-import'

const SESSION = '00000000-0000-4000-8000-000000000001'
let dir: string | undefined
afterEach(async () => {
  if (dir) {
    await rm(dir, { recursive: true, force: true })
  }
})

const row = (uuid: string, fields: Record<string, unknown>) => ({
  uuid,
  sessionId: SESSION,
  timestamp: '2026-01-01T00:00:00.000Z',
  isSidechain: false,
  ...fields
})
const boundary = (uuid: string, isSidechain: boolean) =>
  row(uuid, {
    type: 'system',
    subtype: 'compact_boundary',
    content: 'Conversation compacted',
    isSidechain,
    compactMetadata: { trigger: 'manual', preTokens: 120000 }
  })

it('imports a Claude compaction divider between the turns it separates', async () => {
  dir = await mkdtemp(join(tmpdir(), 'orca-claude-import-'))
  const filePath = join(dir, `${SESSION}.jsonl`)
  const rows = [
    row('u1', { type: 'user', message: { role: 'user', content: 'before' } }),
    row('a1', {
      type: 'assistant',
      message: { id: 'm1', role: 'assistant', content: [{ type: 'text', text: 'answer' }] }
    }),
    boundary('sidechain-boundary', true),
    boundary('b1', false),
    row('summary', {
      type: 'user',
      parentUuid: 'b1',
      isCompactSummary: true,
      message: { role: 'user', content: 'Keep the date format.' }
    }),
    row('u2', { type: 'user', message: { role: 'user', content: 'after' } })
  ]
  await writeFile(filePath, `${rows.map((entry) => JSON.stringify(entry)).join('\n')}\n`)

  const result = await prepareLegacyTranscriptImport({
    agent: 'claude',
    sessionId: SESSION,
    options: { filePath }
  })

  expect(result.ok && result.items.map(({ identity, body }) => ({ identity, body }))).toEqual([
    {
      identity: { provider: 'claude', sessionId: SESSION, uuid: 'u1' },
      body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'before' }] }
    },
    {
      identity: { provider: 'claude', sessionId: SESSION, uuid: 'a1' },
      body: { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: 'answer' }] }
    },
    {
      // The live boundary's identity, so a later catch-up upserts this row instead of adding one.
      identity: { provider: 'claude', sessionId: SESSION, uuid: 'b1' },
      body: {
        kind: 'message',
        role: 'system',
        blocks: [
          {
            type: 'text',
            text: 'Context compacted',
            presentation: 'compaction',
            compaction: {
              evidence: { provider: 'Claude', measurement: 'boundary', trigger: 'manual' },
              tokensBefore: 120000,
              summary: 'Keep the date format.'
            }
          }
        ]
      }
    },
    {
      identity: { provider: 'claude', sessionId: SESSION, uuid: 'u2' },
      body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'after' }] }
    }
  ])
})
