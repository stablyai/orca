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
  expect(sum(changed)).toEqual([8425])
  expect(sum(await scan([root], changed.sources))).toEqual([8425])
  const offline = await scan([], changed.sources)
  expect(sum(offline)).toEqual([8425])
  writeFileSync(path, original)
  const restored = await scan([root], offline.sources)
  expect(sum(restored)).toEqual([8425])
  expect(sum(await scan([root], restored.sources))).toEqual([8425])
  expect(sum(await scan([root]))).toEqual([8425])
  rmSync(path)
  expect(sum(await scan([root], first.sources))).toEqual([4500])
})

it('uses the same database step across conflicting anonymous logs and temporary read failures', async () => {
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
  expect(first.sessions[0]?.totalTokens).toBe(20)
  writeFileSync(path, 'unreadable fixture')
  expect((await scan([root], first.sources)).sessions[0]?.totalTokens).toBe(20)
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

it('keeps separately identified responses across compact and full logs', async () => {
  const fullName = 'transcript_full.jsonl'
  const compactName = 'chunks/transcript/0.jsonl'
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

it('stitches a metered error split inside a UTF-8 code point in numeric chunk order', async () => {
  const root = fixture()
  const first = log(root, 'chunks/transcript/2.jsonl', [])
  const last = log(root, 'chunks/transcript/10.jsonl', [])
  const row = Buffer.from(
    JSON.stringify({
      type: 'PLANNER_RESPONSE',
      source: 'MODEL',
      status: 'ERROR',
      model: '模型',
      step_index: 5,
      input_tokens: 33,
      output_tokens: 2
    })
  )
  const offset = row.indexOf('模') + 1
  writeFileSync(first, row.subarray(0, offset))
  writeFileSync(last, row.subarray(offset))
  const result = await scan([root])
  expect(result.sessions).toMatchObject([{ primaryModel: '模型', totalTokens: 35 }])
})

it('joins an anonymous generation to its metered step across effort-specific model names', async () => {
  const root = fixture()
  const path = join(root, 'conversations', 'session.db')
  mkdirSync(dirname(path))
  const db = new Database(path)
  try {
    db.exec(`
      CREATE TABLE steps(idx INTEGER, metadata BLOB);
      CREATE TABLE gen_metadata(idx INTEGER, data BLOB);
      INSERT INTO steps VALUES (5, X'4a021028');
      INSERT INTO gen_metadata VALUES (1, X'0a13220210288a0104120210289a010567656d6d611203040505');
    `)
  } finally {
    db.close()
  }
  const full = log(root, 'transcript_full.jsonl', [])
  writeFileSync(
    full,
    JSON.stringify({
      type: 'PLANNER_RESPONSE',
      source: 'MODEL',
      step_index: 5,
      input_tokens: 40,
      model: 'gemma-high',
      created_at: '2024-01-01T12:00:00Z'
    })
  )
  const result = await scan([root])
  expect(result.sessions).toMatchObject([
    {
      totalTokens: 40,
      eventCount: 1,
      primaryModel: 'gemma',
      firstTimestamp: '2024-01-01T12:00:00.000Z'
    }
  ])
})

it('credits the original response before the fork and reclaims it after parent removal', async () => {
  const root = fixture()
  const dir = join(root, 'conversations')
  mkdirSync(dir)
  for (const id of ['a', 'z']) {
    const db = new Database(join(dir, `${id}.db`))
    try {
      db.exec(
        "CREATE TABLE steps(idx INTEGER, metadata BLOB); INSERT INTO steps VALUES (1, X'4a0510285a0161')"
      )
      // a references z, which only references its own (now absent) parent.
      db.exec('CREATE TABLE parent_references(data BLOB)')
      db.prepare('INSERT INTO parent_references VALUES (?)').run(
        Buffer.from(id === 'a' ? '32017a' : '320170', 'hex')
      )
    } finally {
      db.close()
    }
  }
  const result = await scan([root])
  expect(result.sessions).toMatchObject([{ sessionId: 'z', totalTokens: 40 }])
  expect((await scan([], result.sources.toReversed())).sessions).toMatchObject([
    { sessionId: 'z', totalTokens: 40 }
  ])
  rmSync(join(dir, 'z.db'))
  expect((await scan([root], result.sources)).sessions).toMatchObject([
    { sessionId: 'a', totalTokens: 40 }
  ])
})

it('credits each distinct retry to its earliest surviving session, even when the total reuses an ID', async () => {
  const root = fixture()
  const dir = join(root, 'conversations')
  mkdirSync(dir)
  const child = new Database(join(dir, 'a.db'))
  try {
    // The fork reports a=100 with components a=60 and b=40.
    child.exec(`
      CREATE TABLE parent_references(data BLOB);
      INSERT INTO parent_references VALUES (X'32017a');
      CREATE TABLE gen_metadata(idx INTEGER, data BLOB);
      INSERT INTO gen_metadata VALUES (1, X'0a1b220510645a01618a01071205103c5a01618a0107120510285a0162120101');
    `)
  } finally {
    child.close()
  }
  const parent = new Database(join(dir, 'z.db'))
  try {
    parent.exec('CREATE TABLE steps(idx INTEGER, metadata BLOB)')
    for (const amount of [60, 70]) {
      parent
        .prepare('INSERT OR REPLACE INTO steps(rowid, idx, metadata) VALUES (1, 1, ?)')
        .run(Buffer.from([74, 5, 16, amount, 90, 1, 97]))
      const result = await scan([root])
      expect(
        result.sessions.map(({ sessionId, totalTokens }) => [sessionId, totalTokens]).sort()
      ).toEqual([
        ['a', 40],
        ['z', amount]
      ])
      expect((await scan([], result.sources.toReversed())).sessions).toEqual(result.sessions)
    }
  } finally {
    parent.close()
  }
})

it('preserves the exact retry breakdown when a fork also reports the aggregate response', async () => {
  const root = fixture()
  const dir = join(root, 'conversations')
  mkdirSync(dir)
  for (const id of ['a', 'b']) {
    const db = new Database(join(dir, `${id}.db`))
    try {
      db.exec(
        "CREATE TABLE steps(idx INTEGER, metadata BLOB); INSERT INTO steps VALUES (1, X'4a0510645a0162')"
      )
      if (id === 'b') {
        db.exec(
          "CREATE TABLE parent_references(data BLOB); INSERT INTO parent_references VALUES (X'320161')"
        )
        // The generation reuses response b for the total of a=60 and b=40.
        db.exec(`
          CREATE TABLE gen_metadata(idx INTEGER, data BLOB);
          INSERT INTO gen_metadata VALUES (1, X'0a1b220510645a01628a01071205103c5a01618a0107120510285a0162120101');
        `)
      }
    } finally {
      db.close()
    }
  }
  const result = await scan([root])
  expect(result.sessions).toMatchObject([{ sessionId: 'a', totalTokens: 100, eventCount: 2 }])
  expect((await scan([], result.sources.toReversed())).sessions).toEqual(result.sessions)
  rmSync(join(dir, 'a.db'))
  expect((await scan([root], result.sources)).sessions).toMatchObject([
    { sessionId: 'b', totalTokens: 100, eventCount: 2 }
  ])
})

it('does not add an anonymous log revision on top of an exact retry split', async () => {
  const root = fixture()
  const path = join(root, 'conversations', 'session.db')
  mkdirSync(dirname(path))
  const db = new Database(path)
  try {
    // Response b occurs on its own before the generation reports a=60 plus b=40.
    db.exec(`
      CREATE TABLE steps(idx INTEGER, metadata BLOB);
      INSERT INTO steps VALUES (1, X'4a0510645a0162');
      CREATE TABLE gen_metadata(idx INTEGER, data BLOB);
      INSERT INTO gen_metadata VALUES (0, X'0a07220510285a0162');
      INSERT INTO gen_metadata VALUES (1, X'0a1b220510645a01628a01071205103c5a01618a0107120510285a0162120101');
    `)
  } finally {
    db.close()
  }
  log(root, 'transcript.jsonl', [[1, 120]])
  const result = await scan([root])
  expect(result.sessions).toMatchObject([{ totalTokens: 100, eventCount: 2 }])
  expect((await scan([], result.sources)).sessions).toEqual(result.sessions)
})

it('keeps one total when a copied generation lacks reasoning on one retry', async () => {
  const root = fixture()
  const dir = join(root, 'conversations')
  mkdirSync(dir)
  // Both copies report b=10 (4 thinking) split into a=6 and b=4.
  for (const [id, data] of [
    ['a', '0a212207180a48045a01628a01091207180648035a01618a01091207180448015a0162'],
    ['b', '0a1f2207180a48045a01628a01091207180648035a01618a0107120518045a0162']
  ] as const) {
    const db = new Database(join(dir, `${id}.db`))
    try {
      db.exec('CREATE TABLE gen_metadata(idx INTEGER, data BLOB)')
      db.prepare('INSERT INTO gen_metadata VALUES (1, ?)').run(Buffer.from(data, 'hex'))
    } finally {
      db.close()
    }
  }
  const result = await scan([root])
  expect(result.dailyAggregates).toMatchObject([{ outputTokens: 10, reasoningOutputTokens: 4 }])
  expect((await scan([], result.sources.toReversed())).dailyAggregates).toEqual(
    result.dailyAggregates
  )
})

it('keeps reasoning from a step when its generation only breaks down output tokens', async () => {
  const root = fixture()
  const dir = join(root, 'conversations')
  mkdirSync(dir)
  const db = new Database(join(dir, 'session.db'))
  try {
    // Step p reports 4 reasoning tokens. Its generation reports only a=6 and b=4.
    db.exec(`
      CREATE TABLE steps(idx INTEGER, metadata BLOB);
      INSERT INTO steps VALUES (1, X'4a07180a48045a0170');
      CREATE TABLE gen_metadata(idx INTEGER, data BLOB);
      INSERT INTO gen_metadata VALUES (0, X'0a1b2205180a5a01708a0107120518065a01618a0107120518045a0162120101');
    `)
  } finally {
    db.close()
  }
  const result = await scan([root])
  expect(result.dailyAggregates).toMatchObject([{ outputTokens: 10, reasoningOutputTokens: 4 }])
})

it('links a generation to the only compatible transcript step among its references', async () => {
  const root = fixture()
  const dir = join(root, 'conversations')
  mkdirSync(dir)
  const db = new Database(join(dir, 'session.db'))
  try {
    db.exec(`
      CREATE TABLE gen_metadata(idx INTEGER, data BLOB);
      INSERT INTO gen_metadata VALUES (0, X'0a04220210281206008301830105');
    `)
  } finally {
    db.close()
  }
  log(root, 'transcript.jsonl', [
    [131, 40],
    [5, 7]
  ])
  expect((await scan([root])).sessions).toMatchObject([{ totalTokens: 47, eventCount: 2 }])
  log(root, 'transcript.jsonl', [
    [131, 40],
    [5, 40]
  ])
  expect((await scan([root])).sessions).toMatchObject([{ totalTokens: 120, eventCount: 3 }])
})
