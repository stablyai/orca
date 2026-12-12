import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import Database from '../sqlite/sync-database'
import { scanAntigravityUsage, type CachedConversation } from './scanner'

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'orca-antigravity-scan-'))
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function log(root: string, name: string, entries: [number, number][]) {
  const path = join(root, 'brain', 'session', '.system_generated', 'logs', name)
  mkdirSync(dirname(path), { recursive: true })
  const rows = entries
    .map(([index, tokens]) =>
      JSON.stringify({
        type: index === 1 ? 'PLANNER_RESPONSE' : 'CHECKPOINT',
        source: index === 1 ? 'MODEL' : 'SYSTEM',
        status: 'DONE',
        step_index: index,
        created_at: '2024-01-01T00:00:00Z',
        input_tokens: tokens
      })
    )
    .join('\n')
  writeFileSync(path, `${rows}\n`)
  return path
}

function scan(
  roots: string[],
  previous: CachedConversation[] = [],
  listedSlotParents = new Set<string>()
) {
  return scanAntigravityUsage(
    { roots, listedSlotParents },
    [],
    previous,
    () => {},
    async () => {}
  )
}

it('fills missing SQLite events from transcript steps with either a warm or a cold cache', async () => {
  const root = fixture()
  const path = join(root, 'conversations', 'session.db')
  mkdirSync(dirname(path))
  const db = new Database(path)
  try {
    db.exec('CREATE TABLE steps(idx INTEGER, metadata BLOB)')
    // Input=40, response ID="a", step time=2025; compact JSONL omits the ID and uses the earlier creation time.
    db.prepare('INSERT INTO steps VALUES (1, ?)').run(
      Buffer.from([10, 6, 8, 128, 139, 210, 187, 6, 74, 5, 16, 40, 90, 1, 97])
    )
  } finally {
    db.close()
  }
  log(root, 'transcript_full.jsonl', [
    [1, 40],
    [2, 7]
  ])
  log(root, 'chunks/transcript/1.jsonl', [[1, 40]])
  log(root, 'chunks/transcript/2.jsonl', [[2, 7]])
  const first = await scan([root])
  const tokens = (result: typeof first) => result.sessions.map((session) => session.totalTokens)
  expect(tokens(first)).toEqual([47])
  expect(first.sources.find((source) => source.database)?.calls).toHaveLength(1)
  writeFileSync(path, 'unreadable SQLite fixture')
  expect(tokens(await scan([root], first.sources))).toEqual([47])
  expect(tokens(await scan([root]))).toEqual([47])
})

it('retries malformed metadata without clearing the last readable meter or hiding a valid deletion', async () => {
  const root = fixture()
  const path = join(root, 'conversations', 'session.db')
  mkdirSync(dirname(path))
  const db = new Database(path)
  try {
    db.exec("CREATE TABLE steps(metadata BLOB); INSERT INTO steps VALUES (X'4a021028')")
    let stamp = Date.parse('2024-01-01T00:00:00Z')
    const rescan = (previous: CachedConversation[] = []) => {
      stamp += 2000
      const next = new Date(stamp)
      utimesSync(path, next, next)
      return scan([root], previous)
    }
    const first = await rescan()
    expect(first.sessions[0]?.totalTokens).toBe(40)
    db.exec("UPDATE steps SET metadata = X'00'")
    const broken = await rescan(first.sources)
    expect(broken.sessions[0]?.totalTokens).toBe(40)
    db.exec("UPDATE steps SET metadata = X'4a02102f'")
    const repaired = await rescan(broken.sources)
    expect(repaired.sessions[0]?.totalTokens).toBe(47)
    db.exec("UPDATE steps SET metadata = X'0a020801'")
    expect((await rescan(repaired.sources)).sessions).toEqual([])
  } finally {
    db.close()
  }
})

it('keeps chunk-only history while a root is offline and drops files confirmed deleted on reconnect', async () => {
  const root = fixture()
  const file = log(root, 'chunks/transcript/1.jsonl', [[1, 40]])
  log(root, 'chunks/transcript/2.jsonl', [[2, 40]])
  const online = await scan([root])
  expect(online.sessions.map((session) => session.totalTokens)).toEqual([80])
  const offline = await scan([], online.sources)
  expect(offline.sessions).toEqual(online.sessions)
  const removed = await scan([], online.sources, new Set([dirname(root)]))
  expect(removed.sessions).toEqual([])
  expect(removed.sources).toEqual([])
  rmSync(file)
  const reconnected = await scan([root], offline.sources)
  expect(reconnected.sessions.map((session) => session.totalTokens)).toEqual([40])
})

it('keeps the SQLite-only retry when a readable transcript survives a database read failure', async () => {
  const root = fixture()
  const path = join(root, 'conversations', 'session.db')
  mkdirSync(dirname(path))
  const db = new Database(path)
  try {
    db.exec('CREATE TABLE steps(idx INTEGER, metadata BLOB)')
    // Both tables report 4425 tokens for the response and 4000 for its separate retry.
    db.exec(
      "CREATE TABLE gen_metadata(data BLOB); INSERT INTO gen_metadata VALUES (X'0a18220810c9225a0377696e8a010b120910a01f5a046661696c')"
    )
    db.prepare('INSERT INTO steps VALUES (1, ?)').run(
      Buffer.from([
        74, 8, 16, 201, 34, 90, 3, 119, 105, 110, 226, 1, 11, 18, 9, 16, 160, 31, 90, 4, 102, 97,
        105, 108
      ])
    )
  } finally {
    db.close()
  }
  log(root, 'transcript.jsonl', [[1, 4425]])
  const first = await scan([root])
  const sum = (result: typeof first) => result.sessions.map((session) => session.totalTokens)
  expect(sum(first)).toEqual([8425])
  const original = readFileSync(path)
  writeFileSync(path, 'unreadable fixture')
  expect(sum(await scan([root], first.sources))).toEqual([8425])
  const updated = log(root, 'transcript.jsonl', [[1, 4500]])
  const stamp = new Date(first.sources.find((source) => source.path === updated)!.mtimeMs + 2000)
  utimesSync(updated, stamp, stamp)
  const changed = await scan([root], first.sources)
  expect(sum(changed)).toEqual([8500])
  expect(sum(await scan([root], changed.sources))).toEqual([8500])
  const offline = await scan([], changed.sources)
  expect(sum(offline)).toEqual([8500])
  writeFileSync(path, original)
  const restored = await scan([root], offline.sources)
  expect(sum(restored)).toEqual([8500])
  expect(sum(await scan([root], restored.sources))).toEqual([8500])
  rmSync(path)
  expect(sum(await scan([root], first.sources))).toEqual([4500])
})

it('keeps an independent anonymous reading when the database for the same step becomes unreadable', async () => {
  const root = fixture()
  const path = join(root, 'conversations', 'session.db')
  mkdirSync(dirname(path))
  const db = new Database(path)
  try {
    db.exec('CREATE TABLE steps(idx INTEGER, metadata BLOB)')
    db.prepare('INSERT INTO steps VALUES (1, ?)').run(Buffer.from([74, 5, 16, 20, 90, 1, 97]))
  } finally {
    db.close()
  }
  log(root, 'transcript.jsonl', [[1, 7]])
  const first = await scan([root])
  expect(first.sessions[0]?.totalTokens).toBe(27)
  writeFileSync(path, 'unreadable fixture')
  expect((await scan([root], first.sources)).sessions[0]?.totalTokens).toBe(27)
})

it('keeps a partially offline session and counts independent responses sharing a step', async () => {
  const a = fixture()
  const b = fixture()
  const path = log(a, 'transcript.jsonl', [[1, 40]])
  const row = { type: 'PLANNER_RESPONSE', source: 'MODEL', status: 'DONE', step_index: 1 }
  writeFileSync(
    path,
    ['first', 'second']
      .map((response_id) => JSON.stringify({ ...row, response_id, input_tokens: 20 }))
      .join('\n')
  )
  log(b, 'transcript.jsonl', [[2, 7]])
  const online = await scan([a, b])
  expect(online.sessions.map((session) => session.totalTokens)).toEqual([47])
  const partial = await scan([b], online.sources)
  expect(partial.sessions.map((session) => session.totalTokens)).toEqual([47])
})

it.each([
  ['transcript_full.jsonl', 'transcript.jsonl'],
  ['transcript_full.jsonl', 'chunks/transcript/0.jsonl'],
  ['chunks/transcript_full/1.jsonl', 'transcript.jsonl'],
  ['chunks/transcript_full/1.jsonl', 'chunks/transcript/0.jsonl']
])('merges overlapping usage from %s and %s', async (fullName, compactName) => {
  const root = fixture()
  const full = log(root, fullName, [])
  const common = {
    type: 'PLANNER_RESPONSE',
    source: 'MODEL',
    status: 'DONE',
    step_index: 1,
    input_tokens: 20
  }
  writeFileSync(
    full,
    ['first', 'second']
      .map((response_id, i) =>
        JSON.stringify({
          ...common,
          response_id,
          created_at: `2024-01-01T00:00:1${i}Z`
        })
      )
      .join('\n')
  )
  log(root, compactName, [[1, 20]])
  expect((await scan([root])).sessions.map((row) => row.totalTokens)).toEqual([40])
  log(root, compactName, [[1, 7]])
  expect((await scan([root])).sessions.map((row) => row.totalTokens)).toEqual([47])
  writeFileSync(full, JSON.stringify({ ...common, response_id: 'first' }))
  expect((await scan([root])).sessions.map((row) => row.totalTokens)).toEqual([27])
})

it('keeps known reasoning across repeated named rows and unindexed transcript copies', async () => {
  const root = fixture()
  const full = log(root, 'transcript_full.jsonl', [])
  const compact = log(root, 'transcript.jsonl', [])
  const row = {
    type: 'PLANNER_RESPONSE',
    source: 'MODEL',
    created_at: '2024-01-01T00:00:00Z',
    output_tokens: 20
  }
  const named = { ...row, step_index: 1, response_id: 'a', output_tokens: 30 }
  const lines = [
    { ...named, thinking_output_tokens: 7 },
    named,
    { ...row, thinking_output_tokens: 5 }
  ]
  writeFileSync(full, lines.map((item) => JSON.stringify(item)).join('\n'))
  writeFileSync(compact, JSON.stringify(row))
  const result = await scan([root])
  expect(result.sessions[0]?.totalTokens).toBe(50)
  expect(result.dailyAggregates[0]?.reasoningOutputTokens).toBe(12)
  writeFileSync(compact, JSON.stringify({ ...row, thinking_output_tokens: 0 }))
  expect((await scan([root])).sessions[0]?.totalTokens).toBe(70)
})

it('keeps a distinct anonymous meter in the same log, regardless of record order', async () => {
  const root = fixture()
  const path = log(root, 'transcript.jsonl', [])
  const entry = { type: 'PLANNER_RESPONSE', source: 'MODEL', step_index: 1 }
  const named = JSON.stringify({ ...entry, response_id: 'a', input_tokens: 20, model: 'a' })
  const other = JSON.stringify({ ...entry, input_tokens: 7, model: 'b' })
  for (const rows of [
    [named, other],
    [other, named]
  ]) {
    writeFileSync(path, rows.join('\n'))
    expect((await scan([root])).sessions.map((row) => row.totalTokens)).toEqual([27])
  }
})

it('skips directory links below a selected conversation root', async () => {
  const root = fixture()
  const outside = fixture()
  log(outside, 'transcript.jsonl', [[1, 20]])
  symlinkSync(join(outside, 'brain'), join(root, 'brain'), 'junction')
  expect((await scan([root])).sessions).toEqual([])
})
