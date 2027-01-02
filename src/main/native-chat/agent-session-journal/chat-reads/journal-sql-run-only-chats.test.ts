import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { JOURNAL_ASYNC_QUESTION_INDEXES } from '../database/journal-async-question-index'
import { runJournalTransaction } from '../database/journal-database'
import { openJournalDomainDatabase } from '../database/journal-domain-database'
import { installJournalEndedTurnCounts } from '../database/journal-ended-turn-counts'
import {
  JournalRunOnlyChatsCache,
  journalRunOnlyInvalidationTarget
} from './journal-run-only-chats-cache'
import { readJournalSqlRunOnlyChats } from './journal-sql-run-only-chats'

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'run-only-chats-'))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

it('keeps a chat run-only, but not single-turn, once it answers another agent', () => {
  const { db } = openJournalDomainDatabase(join(dir, 'journal.db'))
  try {
    runJournalTransaction(db, (writer) => installJournalEndedTurnCounts(writer))
    db.exec(
      `INSERT INTO journal_chat_state(session_id,workspace_id,epoch) VALUES('chat','workspace','e')`
    )
    const insert = db.prepare(
      `INSERT INTO journal_items(session_id,epoch,item_id,ordinal,revision,sequence,sequence_index,owner_fence,
        kind,message_role,turn_marker,lifecycle_state,turn_id,payload_json) VALUES('chat','e',?,?,1,?,0,1,?,?,?,?,?,?)`
    )
    const message = (at: number, body: object) =>
      insert.run(`m${at}`, at, at, 'message', 'user', 0, null, null, JSON.stringify({ body }))
    const endedTurn = (at: number) =>
      insert.run(`t${at}`, at, at, 'turn', null, 1, 'completed', `turn-${at}`, '{}')

    message(1, { automationRun: { runId: 'run' } })
    endedTurn(2)
    expect(readJournalSqlRunOnlyChats(db, ['chat'])).toEqual([
      ['chat', { runId: 'run', singleTurn: true }]
    ])

    message(3, { from: { kind: 'agent' } })
    endedTurn(4)
    expect(readJournalSqlRunOnlyChats(db, ['chat'])).toEqual([
      ['chat', { runId: 'run', singleTurn: false }]
    ])
  } finally {
    db.close()
  }
})

it('joins journal_ended_turn_counts in one query and falls back when the table is absent', () => {
  const { db } = openJournalDomainDatabase(join(dir, 'journal.db'))
  try {
    expect(readJournalSqlRunOnlyChats(db, [])).toEqual([])
    db.exec(`
      INSERT INTO journal_chat_state(session_id,workspace_id,epoch) VALUES
        ('zero','workspace','e'),
        ('one','workspace','e'),
        ('two','workspace','e'),
        ('no-epoch','workspace',NULL);
    `)
    const insert = db.prepare(
      `INSERT INTO journal_items(session_id,epoch,item_id,ordinal,revision,sequence,sequence_index,owner_fence,
        kind,message_role,turn_marker,lifecycle_state,turn_id,payload_json) VALUES(?,'e',?,?,1,?,0,1,?,?,?,?,?,?)`
    )
    for (const sid of ['zero', 'one', 'two']) {
      insert.run(
        sid,
        'm1',
        1,
        1,
        'message',
        'user',
        0,
        null,
        null,
        JSON.stringify({ body: { automationRun: { runId: `run-${sid}` } } })
      )
    }
    insert.run('one', 't1', 2, 2, 'turn', null, 1, 'completed', 'turn-1', '{}')
    insert.run('two', 't1', 2, 2, 'turn', null, 1, 'completed', 'turn-1', '{}')
    insert.run('two', 't2', 3, 3, 'turn', null, 1, 'completed', 'turn-2', '{}')
    db.prepare(
      `INSERT INTO journal_submission_attempts(session_id,epoch,message_id,attempt_sequence,attempt_index,current,
        item_id,ordinal,submitted_at,fingerprint,dispatch_state,admission_body_json,payload_json)
       VALUES('no-epoch','e','m1',1,0,1,'m1',1,1,'fp','accepted',?,'{}')`
    ).run(JSON.stringify({ automationRun: { runId: 'run-no-epoch' } }))

    const ids = ['zero', 'one', 'two', 'no-epoch']
    const expected = [
      ['zero', { runId: 'run-zero', singleTurn: false }],
      ['one', { runId: 'run-one', singleTurn: true }],
      ['two', { runId: 'run-two', singleTurn: false }],
      ['no-epoch', { runId: 'run-no-epoch', singleTurn: false }]
    ]
    // Without journal_ended_turn_counts, fallback counting returns identical results.
    expect(readJournalSqlRunOnlyChats(db, ids)).toEqual(expected)

    runJournalTransaction(db, (writer) => installJournalEndedTurnCounts(writer))
    // Prime table presence once, then verify batch read issues zero per-chat count queries.
    expect(readJournalSqlRunOnlyChats(db, ids)).toEqual(expected)
    const prepare = vi.spyOn(db, 'prepare')
    expect(readJournalSqlRunOnlyChats(db, ids)).toEqual(expected)
    const countLookups = prepare.mock.calls
      .map(([sql]) => sql)
      .filter((sql) => sql.startsWith('SELECT count FROM journal_ended_turn_counts'))
    prepare.mockRestore()
    expect(countLookups).toHaveLength(0)
  } finally {
    db.close()
  }
})

it('pins journal_items_async_question even when sqlite_stat1 predates the additive index', () => {
  const { db } = openJournalDomainDatabase(join(dir, 'journal.db'))
  try {
    const insertState = db.prepare(
      `INSERT INTO journal_chat_state(session_id,workspace_id,epoch) VALUES(?,'workspace','e')`
    )
    const insertItem = db.prepare(
      `INSERT INTO journal_items(session_id,epoch,item_id,ordinal,revision,sequence,sequence_index,owner_fence,
        hidden,root,kind,message_role,command_entry,payload_json) VALUES(?,'e',?,?,1,?,0,1,0,1,'message',?,0,?)`
    )
    for (let i = 0; i < 20; i++) {
      const sid = `seed-${i}`
      insertState.run(sid)
      insertItem.run(
        sid,
        'u1',
        1,
        1,
        'user',
        JSON.stringify({ body: { automationRun: { runId: `r-${i}` } } })
      )
      insertItem.run(sid, 'a1', 2, 2, 'assistant', '{}')
    }
    db.exec('ANALYZE')
    db.exec(JOURNAL_ASYNC_QUESTION_INDEXES)

    const prepare = vi.spyOn(db, 'prepare')
    readJournalSqlRunOnlyChats(db, ['seed-0'])
    const sql = prepare.mock.calls
      .map(([query]) => query)
      .find((query) => query.includes('FROM json_each(?) chat'))
    prepare.mockRestore()
    expect(sql).toBeDefined()
    const plan = db
      .prepare(`EXPLAIN QUERY PLAN ${sql}`)
      .all(JSON.stringify(['seed-0']))
      .map((row) => String(row.detail))
      .join('\n')
    expect(plan).toContain('journal_items_async_question (session_id=?)')
    expect(plan).not.toContain('journal_items_status_assistant')
  } finally {
    db.close()
  }
})

it('caches run-only verdicts and invalidates across mutations and races', async () => {
  const cache = new JournalRunOnlyChatsCache(4)
  const reads: string[][] = []
  const backing = new Map([['run-chat', { runId: 'r1', singleTurn: true }]])
  const readFresh = async (missing: readonly string[]) => {
    reads.push([...missing])
    return new Map(
      missing.flatMap((id) => {
        const entry = backing.get(id)
        return entry ? [[id, entry] as const] : []
      })
    )
  }

  // First read fetches deduplicated misses and caches both positive and negative verdicts.
  const first = await cache.read(['run-chat', 'person-chat', 'run-chat'], readFresh)
  expect([...first.entries()]).toEqual([['run-chat', { runId: 'r1', singleTurn: true }]])
  expect(reads).toEqual([['run-chat', 'person-chat']])
  const firstChat = first.get('run-chat')
  if (firstChat) {
    firstChat.singleTurn = false
  }

  // Second read hits cache for both positive and negative entries without hitting SQLite.
  const second = await cache.read(['run-chat', 'person-chat'], readFresh)
  expect([...second.entries()]).toEqual([['run-chat', { runId: 'r1', singleTurn: true }]])
  expect(reads).toHaveLength(1)

  // Per-session invalidation drops only the mutated session.
  backing.set('run-chat', { runId: 'r1', singleTurn: false })
  cache.invalidate(['run-chat'])
  const third = await cache.read(['run-chat', 'person-chat'], readFresh)
  expect([...third.entries()]).toEqual([['run-chat', { runId: 'r1', singleTurn: false }]])
  expect(reads).toEqual([['run-chat', 'person-chat'], ['run-chat']])

  // An invalidation that settles while a read is in flight prevents caching that stale read.
  const gate = Promise.withResolvers<void>()
  const pending = cache.read(['racing'], async (missing) => {
    reads.push([...missing])
    await gate.promise
    return new Map([['racing', { runId: 'old', singleTurn: true }]])
  })
  cache.invalidate(['racing'])
  gate.resolve()
  expect([...(await pending).entries()]).toEqual([['racing', { runId: 'old', singleTurn: true }]])
  backing.set('racing', { runId: 'fresh', singleTurn: false })
  expect([...(await cache.read(['racing'], readFresh)).entries()]).toEqual([
    ['racing', { runId: 'fresh', singleTurn: false }]
  ])

  // droppedAt overflow clears guards via clearedAt without leaking entries.
  for (let i = 0; i < 6; i++) {
    cache.invalidate([`evict-${i}`])
  }
  expect(
    journalRunOnlyInvalidationTarget({
      type: 'write',
      command: {
        target: { sessionId: 's1', epoch: 'e1', ownerToken: 'o1' },
        operation: { kind: 'queue-resume', fence: 1 },
        effects: [{ kind: 'queue-delete', sessionId: 's2', messageIds: ['m1'] }]
      }
    })
  ).toEqual(['s1', 's2'])
  expect(
    journalRunOnlyInvalidationTarget({
      type: 'write',
      command: {
        target: { sessionId: 's1', epoch: 'e1', ownerToken: 'o1' },
        operation: { kind: 'queue-resume', fence: 1 },
        forkInstall: { token: 't', count: 1, lastItemId: null }
      }
    })
  ).toBeNull()
  expect(
    journalRunOnlyInvalidationTarget({
      type: 'maintenance',
      operation: { kind: 'domain-retired-prune', sessionId: 's3', epoch: 'e1', generation: 1 }
    })
  ).toEqual(['s3'])
  expect(
    journalRunOnlyInvalidationTarget({
      type: 'maintenance',
      operation: { kind: 'stored-output-compaction' }
    })
  ).toBeUndefined()
  expect(
    journalRunOnlyInvalidationTarget({
      type: 'maintenance',
      operation: { kind: 'derived-json-cleanup' }
    })
  ).toBeUndefined()
  expect(
    journalRunOnlyInvalidationTarget({
      type: 'maintenance',
      operation: { kind: 'fork-stage-page', token: 't', ordinal: 0, items: [] }
    })
  ).toBeNull()
})
