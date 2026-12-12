import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import Database from '../sqlite/sync-database'
import { readConversationDatabase } from './conversation-database'

function varint(value: number): Buffer {
  const bytes: number[] = []
  while (value >= 128) {
    bytes.push((value % 128) + 128)
    value = Math.floor(value / 128)
  }
  return Buffer.from([...bytes, value])
}

function field(key: number, value: number | Buffer | string): Buffer {
  if (typeof value === 'number') {
    return Buffer.concat([varint(key * 8), varint(value)])
  }
  const bytes = Buffer.from(value)
  return Buffer.concat([varint(key * 8 + 2), varint(bytes.length), bytes])
}

function conversation(seed: (db: Database) => void) {
  const dir = mkdtempSync(join(tmpdir(), 'orca-agy-usage-'))
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }))
  const path = join(dir, 'sample.db')
  const db = new Database(path)
  try {
    db.exec(`
      CREATE TABLE steps (idx INTEGER PRIMARY KEY, metadata BLOB);
      CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB);
      CREATE TABLE parent_references (idx INTEGER PRIMARY KEY, data BLOB);
    `)
    seed(db)
  } finally {
    db.close()
  }
  return readConversationDatabase(path)
}

it('preserves the steps linked to a generation and the parent conversation across SQLite decoding', () => {
  const primary = Buffer.concat([
    field(2, 20),
    field(4, 10),
    field(5, 170),
    field(3, 50),
    field(9, 12),
    field(7, 'message'),
    field(11, 'success'),
    field(12, 'provider')
  ])
  const retry = Buffer.concat([field(2, 30), field(11, 'retry')])
  const { calls, ancestorIds } = conversation((db) => {
    db.prepare('INSERT INTO steps VALUES (131, ?)').run(
      Buffer.concat([field(8, field(1, 1704067200)), field(9, primary)])
    )
    const generation = Buffer.concat([
      field(4, primary),
      field(17, field(2, primary)),
      field(17, field(2, retry)),
      field(19, 'gemini-4-neon')
    ])
    db.prepare('INSERT INTO gen_metadata VALUES (8, ?)').run(
      Buffer.concat([field(1, generation), field(2, 0), field(2, Buffer.from([131, 1, 5]))])
    )
    db.prepare('INSERT INTO parent_references VALUES (0, ?)').run(
      Buffer.concat([field(1, 'trajectory'), field(6, 'parent')])
    )
  })
  expect(ancestorIds).toEqual(['parent'])
  expect(calls).toMatchObject([
    {
      kind: 'step',
      index: 131,
      timestamp: '2024-01-01T00:00:00.000Z',
      primary: {
        responseId: 'success',
        providerMessageId: 'provider',
        messageId: 'message',
        inputTokens: 200,
        cachedInputTokens: 170,
        outputTokens: 50,
        reasoningOutputTokens: 12
      }
    },
    {
      kind: 'generation',
      index: 8,
      stepIndices: [0, 131, 5],
      model: 'gemini-4-neon',
      timestamp: null,
      primary: { responseId: 'success' },
      attempts: [{ responseId: 'success' }, { responseId: 'retry', inputTokens: 30 }]
    }
  ])
})

it('keeps parent references for forks metered only in the transcript', () => {
  const { calls, ancestorIds } = conversation((db) => {
    db.prepare('INSERT INTO parent_references VALUES (0, ?)').run(field(6, 'parent'))
  })
  expect(calls).toEqual([])
  expect(ancestorIds).toEqual(['parent'])
})

it('retains checkpoint usage recorded only on retries and distinguishes missing reasoning from zero', () => {
  const { calls } = conversation((db) => {
    const first = field(28, field(2, field(3, 7)))
    const second = field(28, field(2, Buffer.concat([field(9, 0), field(10, 9)])))
    db.prepare('INSERT INTO steps VALUES (0, ?)').run(Buffer.concat([first, second]))
  })
  expect(calls).toMatchObject([
    {
      index: 0,
      primary: null,
      attempts: [
        { outputTokens: 7, reasoningOutputTokens: null },
        { outputTokens: 9, reasoningOutputTokens: 0 }
      ]
    }
  ])
})

it('rejects a truncated packed step index instead of accepting a disconnected generation', () => {
  expect(() =>
    conversation((db) => {
      const usage = field(1, field(4, field(2, 40)))
      db.prepare('INSERT INTO gen_metadata VALUES (1, ?)').run(
        Buffer.concat([usage, field(2, Buffer.from([128]))])
      )
    })
  ).toThrow(/varint/)
})
