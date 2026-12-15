import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { expect, it, onTestFinished } from 'vitest'
import Database from '../sqlite/sync-database'
import { readUsageSourceCache, writeUsageSourceCache } from '../usage/cache/usage-source-cache-file'
import { createTestUsageStoreHost } from '../usage/usage-store-host-test-fixture'
import {
  getDefaultAntigravityUsageState,
  normalizeAntigravityUsageState
} from './persisted-state-normalization'
import { AntigravityUsageStore } from './store'
import { scanAntigravityUsage } from './scanner'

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

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'orca-agy-usage-'))
  onTestFinished(() => rmSync(root, { recursive: true, force: true }))
  mkdirSync(join(root, 'conversations'))
  return root
}

function writeConversation(root: string, name: string, seed: (db: Database) => void) {
  const db = new Database(join(root, 'conversations', `${name}.db`))
  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS steps (idx INTEGER PRIMARY KEY, metadata BLOB);
      CREATE TABLE IF NOT EXISTS gen_metadata (idx INTEGER PRIMARY KEY, data BLOB);
      CREATE TABLE IF NOT EXISTS parent_references (idx INTEGER PRIMARY KEY, data BLOB);
    `)
    seed(db)
  } finally {
    db.close()
  }
}

function meter(id: string, input: number) {
  return Buffer.concat([field(11, id), field(2, input)])
}

function step(reading: Buffer, ...attempts: Buffer[]) {
  return Buffer.concat([
    field(8, field(1, 1704067200)),
    field(9, reading),
    ...attempts.map((attempt) => field(28, field(2, attempt)))
  ])
}

it('joins only identical response IDs across steps, generations and attempts', async () => {
  const root = fixture()
  const primary = Buffer.concat([meter('r1', 20), field(4, 10), field(5, 170), field(3, 50)])
  const retry = meter('r2', 30)
  writeConversation(root, 'session', (db) => {
    const insert = db.prepare('INSERT INTO steps (metadata) VALUES (?)')
    insert.run(step(primary, primary, retry, meter('r3', 30)))
    insert.run(step(Buffer.concat([field(2, 500), field(7, 'message'), field(12, 'provider')])))
    insert.run(field(28, field(2, meter('r4', 7))))
    const generation = Buffer.concat([
      field(4, Buffer.concat([primary, field(9, 12)])),
      field(17, field(2, primary)),
      field(17, field(2, retry)),
      field(19, 'gemini')
    ])
    db.prepare('INSERT INTO gen_metadata (data) VALUES (?)').run(field(1, generation))
  })
  const { dailyAggregates, sessions, coverage } = await scanAntigravityUsage(
    { roots: [root] },
    [],
    []
  )
  expect(coverage).toEqual({ unavailable: 0, undated: 1 })
  expect(sessions).toMatchObject([
    {
      eventCount: 3,
      totalTokens: 310,
      totalCachedInputTokens: 170,
      totalOutputTokens: 50,
      totalReasoningOutputTokens: 12
    }
  ])
  expect(dailyAggregates).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ model: 'gemini', totalTokens: 280 }),
      expect.objectContaining({ model: null, totalTokens: 30 })
    ])
  )
})

it('keeps the original owner across cache reload and releases it when the parent is deleted', async () => {
  const root = fixture()
  const common = step(meter('original', 41))
  writeConversation(root, 'z-parent', (db) =>
    db.prepare('INSERT INTO steps VALUES (0,?)').run(common)
  )
  writeConversation(root, 'a-fork', (db) => {
    db.prepare('INSERT INTO parent_references VALUES (0,?)').run(field(6, 'z-parent'))
    const insert = db.prepare('INSERT INTO steps (metadata) VALUES (?)')
    insert.run(common)
    insert.run(step(meter('new', 9)))
  })
  const first = await scanAntigravityUsage({ roots: [root] }, [], [])
  const ref = {
    path: join(root, 'cache.json'),
    worktreeFingerprint: null,
    schemaVersion: getDefaultAntigravityUsageState().schemaVersion
  }
  await writeUsageSourceCache(ref, first.sources)
  const cached = await readUsageSourceCache<(typeof first.sources)[number]>(ref)
  expect(cached).toHaveLength(2)
  const again = await scanAntigravityUsage({ roots: [root] }, [], cached)
  expect(again.sessions).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ sessionId: 'z-parent', totalTokens: 41 }),
      expect.objectContaining({ sessionId: 'a-fork', totalTokens: 9 })
    ])
  )
  rmSync(join(root, 'conversations', 'z-parent.db'))
  const fork = await scanAntigravityUsage({ roots: [root] }, [], cached)
  expect(fork.sessions).toMatchObject([{ sessionId: 'a-fork', totalTokens: 50 }])
  const empty = await scanAntigravityUsage({ roots: [fixture()] }, [], cached)
  expect(empty.sessions).toEqual([])
  expect(empty.sources).toEqual([])
})

it('reuses only the unreadable database while publishing new measurements from the others', async () => {
  const root = fixture()
  for (const name of ['a', 'b']) {
    writeConversation(root, name, (db) =>
      db.prepare('INSERT INTO steps VALUES (0,?)').run(step(meter(name, 10)))
    )
  }
  const first = await scanAntigravityUsage({ roots: [root] }, [], [])
  writeFileSync(join(root, 'conversations', 'a.db'), 'unreadable')
  writeFileSync(join(root, 'conversations', 'b.meta'), '{')
  writeConversation(root, 'b', (db) =>
    db.prepare('INSERT INTO steps VALUES (1,?)').run(step(meter('new', 30)))
  )
  const next = await scanAntigravityUsage({ roots: [root] }, [], first.sources)
  expect(next.coverage.unavailable).toBe(1)
  expect(next.dailyAggregates).toMatchObject([{ totalTokens: 50, eventCount: 3 }])
})

it('keeps the project while its index is unreadable but releases it on removal', async () => {
  const root = fixture()
  const index = join(root, 'conversation_summaries.db')
  const db = new Database(index)
  try {
    db.exec('CREATE TABLE conversation_summaries (conversation_id TEXT, workspace_uris TEXT)')
    db.prepare('INSERT INTO conversation_summaries VALUES (?, ?)').run(
      'a',
      JSON.stringify([pathToFileURL(root).href])
    )
  } finally {
    db.close()
  }
  const trees = [{ repoId: 'r', worktreeId: 'w', path: root, displayName: 'Project' }]
  writeConversation(root, 'a', (db) =>
    db.prepare('INSERT INTO steps VALUES (0,?)').run(step(meter('first', 10)))
  )
  const first = await scanAntigravityUsage({ roots: [root] }, trees, [])
  writeFileSync(index, 'unreadable')
  writeConversation(root, 'a', (db) =>
    db.prepare('INSERT INTO steps VALUES (1,?)').run(step(meter('second', 15)))
  )
  const next = await scanAntigravityUsage({ roots: [root] }, trees, first.sources)
  expect(next.coverage.unavailable).toBe(1)
  expect(next.dailyAggregates).toMatchObject([{ worktreeId: 'w', totalTokens: 25 }])
  rmSync(index)
  const removed = await scanAntigravityUsage({ roots: [root] }, trees, next.sources)
  expect(removed.coverage.unavailable).toBe(0)
  expect(removed.dailyAggregates).toMatchObject([{ worktreeId: null, totalTokens: 25 }])
})

it('retains only slots under a parent that failed to list, until the next successful listing', async () => {
  const parent = fixture()
  const slot = join(parent, 'slot')
  mkdirSync(join(slot, 'conversations'), { recursive: true })
  const other = fixture()
  for (const root of [slot, other]) {
    writeConversation(root, 'a', (db) =>
      db.prepare('INSERT INTO steps VALUES (0,?)').run(step(meter(root, 20)))
    )
  }
  const first = await scanAntigravityUsage({ roots: [slot, other] }, [], [])
  const next = await scanAntigravityUsage(
    { roots: [], unavailableParents: new Set([parent]) },
    [],
    first.sources
  )
  expect(next.coverage.unavailable).toBe(1)
  expect(next.sources).toMatchObject([{ path: join(slot, 'conversations', 'a.db') }])
  expect(next.dailyAggregates).toMatchObject([{ totalTokens: 20 }])
  const empty = await scanAntigravityUsage({ roots: [] }, [], next.sources)
  expect(empty.sources).toEqual([])
  expect(empty.dailyAggregates).toEqual([])
})

it('fills a missing workspace only from an unambiguous copy of the same response and session', async () => {
  const missing = fixture()
  const known = fixture()
  const other = fixture()
  const reading = step(meter('shared', 20))
  for (const root of [missing, known, other]) {
    writeConversation(root, 'session', (db) =>
      db.prepare('INSERT INTO steps VALUES (0,?)').run(reading)
    )
  }
  for (const root of [known, other]) {
    writeFileSync(join(root, 'conversations', 'session.meta'), JSON.stringify({ cwd: root }))
  }
  const trees = [{ repoId: 'r', worktreeId: 'w', path: known, displayName: 'Project' }]
  for (const roots of [
    [missing, known],
    [known, missing]
  ]) {
    const report = await scanAntigravityUsage({ roots }, trees, [])
    expect(report.dailyAggregates).toMatchObject([{ worktreeId: 'w', totalTokens: 20 }])
  }
  const conflict = await scanAntigravityUsage({ roots: [missing, known, other] }, trees, [])
  expect(conflict.dailyAggregates).toMatchObject([{ projectKey: 'unscoped', totalTokens: 20 }])
})

it('filters days and projects before combining a persisted session', async () => {
  const project = fixture()
  const outside = fixture()
  const now = Math.floor(Date.now() / 1000)
  const dated = (age: number, input: number) =>
    Buffer.concat([field(8, field(1, now - age * 86400)), field(9, meter(String(input), input))])
  writeConversation(project, 's', (db) => {
    const insert = db.prepare('INSERT INTO steps (metadata) VALUES (?)')
    insert.run(dated(1, 10))
    insert.run(dated(14, 30))
  })
  writeFileSync(join(project, 'conversations', 's.meta'), JSON.stringify({ cwd: project }))
  writeConversation(outside, 's', (db) =>
    db.prepare('INSERT INTO steps VALUES (0,?)').run(dated(1, 20))
  )
  const report = await scanAntigravityUsage(
    { roots: [project, outside] },
    [{ repoId: 'r', worktreeId: 'w', path: project, displayName: 'Project' }],
    []
  )
  const state = getDefaultAntigravityUsageState()
  state.scanState.enabled = true
  state.sessions = report.sessions
  state.dailyAggregates = report.dailyAggregates
  writeFileSync(join(project, 'orca-antigravity-usage.json'), JSON.stringify(state))
  const store = new AntigravityUsageStore(createTestUsageStoreHost({ userDataPath: project }))
  await store.whenLoaded()
  for (const [scope, range, expected] of [
    ['orca', '7d', 10],
    ['orca', '30d', 40],
    ['all', '7d', 30],
    ['all', '30d', 60]
  ] as const) {
    const snapshot = store.getSnapshot(scope, range)
    expect(snapshot.summary).toMatchObject({ sessions: 1, totalTokens: expected })
    expect(snapshot.recentSessions).toMatchObject([{ totalTokens: expected }])
  }
})

it('discards an incompatible cached report without changing the tracking preference', () => {
  const state = getDefaultAntigravityUsageState()
  state.schemaVersion--
  state.scanState.enabled = true
  state.scanState.lastScanCompletedAt = 100
  const normalized = normalizeAntigravityUsageState(state)
  expect(normalized.scanState).toMatchObject({ enabled: true, lastScanCompletedAt: null })
})
