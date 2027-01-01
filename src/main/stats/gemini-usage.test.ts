import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, it } from 'vitest'
import { createGeminiUsageReader } from './gemini-usage'

function varint(value: number): number[] {
  const encoded: number[] = []
  while (value >= 128) {
    encoded.push((value % 128) + 128)
    value = Math.floor(value / 128)
  }
  return [...encoded, value]
}

function field(id: number, value: number | number[]): number[] {
  return typeof value === 'number'
    ? [...varint(id * 8), ...varint(value)]
    : [...varint(id * 8 + 2), ...varint(value.length), ...value]
}

function metadata(responseId: number, provider = 24, timestamp = 1797328200): Uint8Array {
  return Uint8Array.from([
    ...field(1, field(1, timestamp)),
    ...field(9, [
      ...field(1, 1532),
      ...field(2, 1_000),
      ...field(3, 120),
      ...field(5, 9_000),
      ...field(6, provider),
      ...field(9, 80),
      ...field(11, [responseId])
    ])
  ])
}

it('counts each Gemini response once, including new committed WAL records', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-gemini-usage-'))
  const cli = join(root, '.gemini', 'antigravity-cli', 'conversations')
  const orca = join(root, 'agy-sessions', 'test', 'conversations')
  await Promise.all([mkdir(cli, { recursive: true }), mkdir(orca, { recursive: true })])
  const cliDb = new DatabaseSync(join(cli, 'cli.db'))
  const orcaDb = new DatabaseSync(join(orca, 'orca.db'))
  try {
    for (const db of [cliDb, orcaDb]) {
      db.exec(
        'PRAGMA journal_mode = WAL; CREATE TABLE steps (idx INTEGER PRIMARY KEY, metadata BLOB)'
      )
      db.prepare('INSERT INTO steps VALUES (0, ?)').run(metadata(1))
    }
    cliDb.prepare('INSERT INTO steps VALUES (1, ?)').run(metadata(2, 26))
    const readUsage = createGeminiUsageReader(root, root)
    const initial = await readUsage()
    expect(initial.totals).toEqual({
      input: 1_000,
      cached: 9_000,
      output: 120,
      reasoning: 80,
      total: 10_120,
      requests: 1,
      costUsd: 0.00615,
      unpricedRequests: 0
    })
    expect(initial.sources[0].source).toBe('orca')
    cliDb.prepare('INSERT INTO steps VALUES (2, ?)').run(metadata(3))
    cliDb.prepare('INSERT INTO steps VALUES (3, ?)').run(metadata(4, 24, 8_640_000_000_001))
    const updated = await readUsage()
    expect(updated.totals.total).toBe(20_240)
    expect(updated.totals.requests).toBe(2)
    expect(updated.incompleteDatabases).toBe(1)
    expect(await readUsage()).toEqual({ ...updated, scannedAt: expect.any(Number) })
    expect(updated.models).toHaveLength(1)
  } finally {
    cliDb.close()
    orcaDb.close()
    await rm(root, { recursive: true, force: true })
  }
})
