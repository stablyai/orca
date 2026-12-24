import { afterEach, expect, it } from 'vitest'
import { INBOX_HISTORY_PAGE_MAX_BYTES } from '../../../../../shared/orchestration/inbox-history-page'
import { OrchestrationDb } from '../orchestration-db'
import { readInboxHistoryPage } from './inbox-history-page'

const opened: OrchestrationDb[] = []
afterEach(() => opened.splice(0).forEach((db) => db.close()))

function database() {
  const db = new OrchestrationDb(':memory:')
  opened.push(db)
  const run = db.createRun({
    objective: 'history',
    coordinatorHandle: 'coord',
    coordinatorPaneKey: null
  })
  const other = db.createRun({
    objective: 'other history',
    coordinatorHandle: 'other',
    coordinatorPaneKey: null
  })
  const add = (body: string, to = `run:${run.id}`, runId = run.id) =>
    db.insertMessage({
      from: 'worker',
      to,
      runId,
      body,
      subject: 'retained history',
      type: 'status',
      payload: JSON.stringify({ taskId: 'task-fixture', outcome: 'failed' })
    })
  return { db, run, other, add }
}

const stored = (db: OrchestrationDb) => ({
  messages: db.db.prepare('SELECT * FROM messages ORDER BY sequence').all(),
  deliveries: db.db.prepare('SELECT * FROM deliveries ORDER BY id').all()
})

it('walks more than 1000 retained rows in mailbox scope without consuming mail or adding later arrivals', () => {
  const { db, run, other, add } = database()
  const target = `run:${run.id}`
  const expected: string[] = []
  for (let index = 0; index < 1_205; index += 1) {
    expected.push(add(`history-${index}`).id)
  }
  const worker = add('worker mailbox', 'dispatch:worker')
  const otherRun = add('other run', target, other.id)
  db.db
    .prepare(
      "UPDATE messages SET read = 1, delivered_at = '2026-12-01 01:02:03' WHERE sequence % 3 = 0"
    )
    .run()
  db.db
    .prepare(`INSERT INTO deliveries (id, run_id, mailbox_handle, consumer_generation, message_ids, status)
    VALUES ('delivery-fixture', ?, ?, 1, ?, 'outstanding')`)
    .run(run.id, target, JSON.stringify(expected.slice(0, 2)))
  const scope = { terminal: target, run: run.id }
  const before = stored(db)
  const first = readInboxHistoryPage(db, scope, { size: 1_000 })
  expect(first.count).toBe(1_000)
  expect(first.pagination.hasMore).toBe(true)
  expect(first.pagination.nextCursor).toEqual(expect.any(String))
  expect(stored(db)).toEqual(before)
  expect(first.messages[0]).toMatchObject({
    id: expected.at(-1),
    body: 'history-1204',
    run_id: run.id,
    to_handle: target
  })
  expect(first.messages.some((row) => row.created_at.endsWith('Z'))).toBe(true)
  expect(first.messages.some((row) => row.read === 1)).toBe(true)

  const newer = add('arrived between pages')
  const now = stored(db)
  const last = readInboxHistoryPage(db, scope, {
    size: 1_000,
    cursor: first.pagination.nextCursor!
  })
  expect(last.count).toBe(205)
  expect(last.pagination).toEqual({ ...first.pagination, hasMore: false, nextCursor: null })
  const ids = [...first.messages, ...last.messages].map((row) => row.id)
  expect(ids).toEqual(expected.toReversed())
  expect(new Set(ids).size).toBe(1_205)
  expect(ids).not.toContain(newer.id)
  expect(stored(db)).toEqual(now)

  const runOnly = readInboxHistoryPage(db, { run: run.id }, { size: 2 })
  expect(runOnly.messages.map((row) => row.id)).toEqual([newer.id, worker.id])
  const mailboxOnly = readInboxHistoryPage(db, { terminal: target }, { size: 2 })
  expect(mailboxOnly.messages.map((row) => row.id)).toEqual([newer.id, otherRun.id])
  expect(readInboxHistoryPage(db, { terminal: 'never-used' }, { size: 3 })).toEqual({
    messages: [],
    count: 0,
    pagination: {
      version: 1,
      throughSequence: 0,
      nextCursor: null,
      hasMore: false,
      consistency: 'bounded-live-read'
    }
  })
})

it('fits complete Unicode records within the byte budget and never skips an oversized next record', () => {
  const { db, run, add } = database()
  const body = '邮件🙂"\\\n'.repeat(24_000)
  const expected = Array.from({ length: 5 }, () => add(body).id).toReversed()
  const ids: string[] = []
  let cursor: string | undefined
  do {
    const page = readInboxHistoryPage(db, { run: run.id }, { size: 100, cursor })
    expect(Buffer.byteLength(JSON.stringify(page), 'utf8')).toBeLessThanOrEqual(
      INBOX_HISTORY_PAGE_MAX_BYTES
    )
    expect(page.count).toBeLessThanOrEqual(2)
    expect(page.messages.every((message) => message.body === body)).toBe(true)
    ids.push(...page.messages.map((message) => message.id))
    cursor = page.pagination.nextCursor ?? undefined
    expect(page.pagination.hasMore).toBe(cursor !== undefined)
  } while (cursor)
  expect(ids).toEqual(expected)

  const large = add('邮件🙂'.repeat(120_000))
  const newest = add('small newest record')
  const first = readInboxHistoryPage(db, { run: run.id }, { size: 100 })
  expect(first.messages.map((message) => message.id)).toEqual([newest.id])
  const before = stored(db)
  const next = { size: 100, cursor: first.pagination.nextCursor! }
  expect(() => readInboxHistoryPage(db, { run: run.id }, next)).toThrow(
    `Message ${large.id} is too large`
  )
  expect(() => readInboxHistoryPage(db, { run: run.id }, next)).toThrow(
    `Message ${large.id} is too large`
  )
  expect(stored(db)).toEqual(before)
})

it('refuses changed filters and expired anchor identity instead of claiming complete history', () => {
  const { db, run, other, add } = database()
  add('oldest')
  add('middle')
  const anchor = add('newest')
  const scope = { terminal: `run:${run.id}`, run: run.id }
  const first = readInboxHistoryPage(db, scope, { size: 1 })
  const request = { size: 1, cursor: first.pagination.nextCursor! }
  expect(() => readInboxHistoryPage(db, { ...scope, run: other.id }, request)).toThrow(
    'same --terminal and --run'
  )
  expect(() => readInboxHistoryPage(db, { run: run.id }, request)).toThrow(
    'same --terminal and --run'
  )
  expect(() => readInboxHistoryPage(db, scope, { size: 1, cursor: 'invalid-cursor' })).toThrow(
    'Invalid inbox history cursor'
  )
  db.db.prepare('DELETE FROM messages WHERE id = ?').run(anchor.id)
  expect(() => readInboxHistoryPage(db, scope, request)).toThrow('cursor has expired')
  // A reset/import may reuse the sequence number, but a different row cannot continue this walk.
  db.db
    .prepare(`INSERT INTO messages (id, run_id, from_handle, to_handle, subject, body, type, priority, sequence)
    VALUES ('different-anchor', ?, 'worker', ?, 'replacement', '', 'status', 'normal', ?)`)
    .run(run.id, scope.terminal, anchor.sequence)
  expect(() => readInboxHistoryPage(db, scope, request)).toThrow('cursor has expired')
})
