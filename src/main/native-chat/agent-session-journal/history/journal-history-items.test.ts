import { mkdtempDisposableSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { serialize } from 'node:v8'
import { describe, expect, it } from 'vitest'
import Database from '../../../sqlite/sync-database'
import type {
  AgentJournalItemBody,
  AgentJournalRenderItem
} from '#shared/agent-session/journal/agent-session-journal-types'
import type { AgentJournalTurnScope } from '#shared/agent-session/journal/agent-session-journal-turn-scope'
import { migrateJournalDomainSchema } from '../database/journal-domain-schema'
import { writeJournalDomainCurrentItem } from '../items/journal-domain-current-item'
import { runJournalTransaction } from '../database/journal-database'
import { journalSqlReads } from '../journal-sql-reads'
import { readJournalSqlPoint, type JournalSqlPointReadResult } from '../journal-sql-point-read'
import type { JournalSqlPointRead } from '../journal-sql-point-read-types'
import { journalSqlFailure, restoreJournalSqlFailure } from '../journal-sql-failure'
import type { JournalHistoryItem } from './journal-history-items'
import { readJournalDomainHistoryPage } from './journal-domain-history-page'
import { compactKimiReasoningPage } from '../maintenance/journal-kimi-reasoning-compaction'
import { JournalForkStages } from '../forks/journal-fork-stages'
import { agentJournalItemKey } from '#shared/agent-session/journal/agent-session-journal-item-key'

const target = { sessionId: 'chat', epoch: 'epoch' }
const MiB = 2 ** 20
const THREAD: AgentJournalTurnScope = { kind: 'thread' }

type Row = { itemId: string; body: AgentJournalItemBody; turnScope?: AgentJournalTurnScope }

const user = (itemId: string, turnScope: AgentJournalTurnScope = THREAD): Row => ({
  itemId,
  turnScope,
  body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: itemId }] }
})
const reply = (itemId: string, turnScope: AgentJournalTurnScope, bytes = 8): Row => ({
  itemId,
  turnScope,
  body: {
    kind: 'message',
    role: 'assistant',
    state: 'completed',
    blocks: [{ type: 'text', text: 'x'.repeat(bytes) }]
  }
})
const turn = (itemId: string, userItemId: string): Row => ({
  itemId,
  turnScope: THREAD,
  body: { kind: 'turn', turnId: itemId, state: 'completed', userItemId }
})
const inTurn = (turnItemId: string): AgentJournalTurnScope => ({ kind: 'turn', turnItemId })

function openDb(
  rows: readonly Row[],
  hidden: readonly Row[] = [],
  filename = ':memory:'
): Database.Database {
  const db = new Database(filename)
  migrateJournalDomainSchema(db)
  db.prepare(`INSERT INTO journal_chat_state(session_id,workspace_id,epoch,last_sequence,highest_fence)
    VALUES('chat','workspace','epoch',?,1)`).run(rows.length + hidden.length + 1)
  runJournalTransaction(db, () => {
    for (const [index, row] of [...rows, ...hidden].entries()) {
      const item: AgentJournalRenderItem = {
        itemId: row.itemId,
        revision: 1,
        sequence: index + 1,
        observedAt: index + 1,
        body: row.body,
        ...(row.turnScope ? { turnScope: row.turnScope } : {})
      }
      writeJournalDomainCurrentItem(db, target, {
        item,
        hidden: index >= rows.length,
        ownerFence: 1
      })
    }
  })
  return db
}

/** The real point reader, as the reader worker runs it, with each history page observed. */
function pagedReads(
  db: Database.Database,
  between?: (page: number) => void,
  rewrite?: (reply: Extract<JournalSqlPointReadResult, { kind: 'history-items' }>) => unknown
) {
  const pages: Extract<JournalSqlPointReadResult, { kind: 'history-items' }>[] = []
  const reads = journalSqlReads(
    {
      point: async (request: JournalSqlPointRead): Promise<JournalSqlPointReadResult> => {
        let result: JournalSqlPointReadResult
        try {
          result = readJournalSqlPoint(db, request)
        } catch (error) {
          // A refusal crosses the worker boundary as a failure record.
          throw restoreJournalSqlFailure(journalSqlFailure(error))
        }
        if (result.kind !== 'history-items') {
          return result
        }
        pages.push(result)
        between?.(pages.length)
        return rewrite ? JSON.parse(JSON.stringify(rewrite(result))) : result
      }
    },
    target.sessionId
  )
  return { reads, pages }
}

const shape = (items: readonly JournalHistoryItem[]) =>
  items.map(({ key, canonicalItemId, item, removed, openedTurnIds }) => ({
    key,
    canonicalItemId,
    itemId: item?.itemId ?? null,
    removed,
    openedTurnIds
  }))

function graphDb(): Database.Database {
  const db = openDb(
    [
      user('u1'),
      turn('t1', 'u1'),
      turn('t2', 'u1'),
      turn('t3', 'u1'),
      reply('a1', inTurn('t1')),
      // A discovered user row that opened turns of its own, in a turn <-> user cycle.
      user('u2', inTurn('t4')),
      turn('t4', 'u2'),
      turn('t5', 'u2'),
      reply('a2', inTurn('t4')),
      reply('big1', THREAD, 1.5 * MiB),
      reply('big2', THREAD, 1.5 * MiB)
    ],
    [reply('h1', THREAD)]
  )
  db.prepare(
    `INSERT INTO journal_item_aliases(session_id,epoch,provider_item_id,item_id) VALUES(?,?,?,?)`
  ).run(target.sessionId, target.epoch, 'p-alias', 'a1')
  db.prepare(
    `INSERT INTO journal_item_tombstones(session_id,epoch,item_id,revision) VALUES(?,?,?,1)`
  ).run(target.sessionId, target.epoch, 'gone')
  return db
}

const REQUESTED = ['u1', 'p-alias', 'big1', 'a2', 'missing', 'h1', 'u1', 'gone', 'big2']

describe('history-items continuation', () => {
  it('answers each key once in first-discovery order, in pages whose real replies fit 2 MiB', async () => {
    const { reads, pages } = pagedReads(graphDb())

    const items = await reads.historyItems(REQUESTED, { includeOpeners: true })

    expect(shape(items)).toEqual([
      {
        key: 'u1',
        canonicalItemId: 'u1',
        itemId: 'u1',
        removed: false,
        openedTurnIds: ['t1', 't2', 't3']
      },
      { key: 'p-alias', canonicalItemId: 'a1', itemId: 'a1', removed: false },
      { key: 'big1', canonicalItemId: 'big1', itemId: 'big1', removed: false },
      { key: 'a2', canonicalItemId: 'a2', itemId: 'a2', removed: false },
      { key: 'missing', canonicalItemId: 'missing', itemId: null, removed: false },
      { key: 'h1', canonicalItemId: 'h1', itemId: null, removed: true },
      { key: 'gone', canonicalItemId: 'gone', itemId: null, removed: true },
      { key: 'big2', canonicalItemId: 'big2', itemId: 'big2', removed: false },
      { key: 't1', canonicalItemId: 't1', itemId: 't1', removed: false },
      { key: 't2', canonicalItemId: 't2', itemId: 't2', removed: false },
      { key: 't3', canonicalItemId: 't3', itemId: 't3', removed: false },
      { key: 'a1', canonicalItemId: 'a1', itemId: 'a1', removed: false },
      { key: 't4', canonicalItemId: 't4', itemId: 't4', removed: false },
      { key: 'u2', canonicalItemId: 'u2', itemId: 'u2', removed: false }
    ])
    expect(items.find(({ key }) => key === 'big1')?.item?.body).toEqual(
      reply('big1', THREAD, 1.5 * MiB).body
    )
    expect(pages.map((page) => page.items.length)).toEqual([7, 6, 1])
    for (const page of pages) {
      const { items: entries, bytes } = page
      expect(bytes).toEqual(entries.map((entry) => Buffer.byteLength(JSON.stringify(entry))))
      expect(Buffer.byteLength(JSON.stringify(page), 'utf8')).toBeLessThanOrEqual(2 * MiB)
      expect(serialize(page).byteLength).toBeLessThanOrEqual(2 * MiB)
    }
  })

  it('refuses past 4,096 keys discovered across pages, with no partial answer', async () => {
    const rows = Array.from({ length: 2_049 }, (_, index) => [
      turn(`t${index}`, 'nobody'),
      reply(`r${index}`, inTurn(`t${index}`))
    ]).flat()
    const { reads, pages } = pagedReads(openDb(rows))

    await expect(
      reads.historyItems(rows.flatMap((row) => (row.itemId.startsWith('r') ? [row.itemId] : [])))
    ).rejects.toThrow('history-workspace-too-large')
    expect(pages).toHaveLength(2)
  })

  it.each([
    ['no entries', () => ({ kind: 'history-items', items: [], bytes: [] })],
    ['items that are not an array', () => ({ kind: 'history-items', items: 'x', bytes: [] })],
    [
      'a mismatched key',
      (page: HistoryPage) => ({ ...page, items: [{ ...page.items[0]!, key: 'other' }] })
    ],
    ['fewer sizes than entries', (page: HistoryPage) => ({ ...page, bytes: [] })],
    ['a fractional size', (page: HistoryPage) => ({ ...page, bytes: [1.5] })],
    ['a size too small for any entry', (page: HistoryPage) => ({ ...page, bytes: [1] })],
    [
      'openers past the requested keys',
      (page: HistoryPage) => ({ ...page, items: [{ ...page.items[0]!, openedTurnIds: ['t1'] }] })
    ]
  ])('rejects a page with %s', async (_label, rewrite) => {
    const { reads } = pagedReads(openDb([user('u1'), turn('t1', 'u1')]), undefined, rewrite)

    await expect(reads.historyItems(['u1'])).rejects.toThrow(
      'journal reader answered a malformed history-items page'
    )
  })

  it('answers a key deleted or hidden between pages once, as absent', async () => {
    const db = openDb([
      reply('big1', THREAD, 1.5 * MiB),
      reply('big2', THREAD, 1.5 * MiB),
      reply('gone-later', THREAD),
      reply('hidden-later', THREAD)
    ])
    const { reads, pages } = pagedReads(db, (page) => {
      if (page === 1) {
        db.prepare(`DELETE FROM journal_items WHERE item_id='gone-later'`).run()
        db.prepare(`UPDATE journal_items SET hidden=1 WHERE item_id='hidden-later'`).run()
      }
    })

    const items = await reads.historyItems(['big1', 'big2', 'gone-later', 'hidden-later'])

    expect(pages).toHaveLength(2)
    expect(shape(items)).toEqual([
      { key: 'big1', canonicalItemId: 'big1', itemId: 'big1', removed: false },
      { key: 'big2', canonicalItemId: 'big2', itemId: 'big2', removed: false },
      { key: 'gone-later', canonicalItemId: 'gone-later', itemId: null, removed: false },
      { key: 'hidden-later', canonicalItemId: 'hidden-later', itemId: null, removed: true }
    ])
  })
})

type SequencedRow = Row & { sequence: number; sequenceIndex?: number }

function openSequencedDb(rows: readonly SequencedRow[]): Database.Database {
  const db = new Database(':memory:')
  migrateJournalDomainSchema(db)
  const lastSequence = rows.reduce((max, row) => Math.max(max, row.sequence), 0)
  db.prepare(
    `INSERT INTO journal_chat_state(session_id,workspace_id,epoch,last_sequence,highest_fence)
    VALUES('chat','workspace','epoch',?,1)`
  ).run(lastSequence)
  runJournalTransaction(db, () => {
    for (const [index, row] of rows.entries()) {
      const item: AgentJournalRenderItem = {
        itemId: row.itemId,
        revision: 1,
        sequence: row.sequence,
        ...(row.sequenceIndex !== undefined ? { sequenceIndex: row.sequenceIndex } : {}),
        observedAt: index + 1,
        body: row.body,
        ...(row.turnScope ? { turnScope: row.turnScope } : {})
      }
      writeJournalDomainCurrentItem(db, target, {
        item,
        hidden: false,
        ownerFence: 1
      })
    }
  })
  return db
}

describe('history window crossing sequence groups', () => {
  const key = (recordId: string) =>
    agentJournalItemKey({ provider: 'legacy', agent: 'kimi', sessionId: 'chat', recordId })
  const kimiTurn: Row = {
    itemId: key('turn-lifecycle:p:k:prompt'),
    turnScope: THREAD,
    body: {
      kind: 'turn',
      turnId: 'p:k:prompt',
      state: 'completed',
      userItemId: 'u',
      completedAt: 150
    }
  }
  const thought = (id: string, text: string): Row => ({
    itemId: key(`item:p:k:k/${encodeURIComponent(`message:${JSON.stringify([id, 'reasoning'])}`)}`),
    turnScope: inTurn(kimiTurn.itemId),
    body: { kind: 'message', role: 'reasoning', blocks: [{ type: 'text', text }] }
  })

  it('resumes a paged Kimi step after reopening without losing text or merging retries', () => {
    const text = '0123456789abcdefghijklmnopqrstuvwxyz思考'
    const rows: Row[] = [
      user('u'),
      kimiTurn,
      ...Array.from(text, (char, i) => thought(`relay:r-1:${i + 1}:thought_1_2_${i}`, char)),
      thought('relay:r-1:39:thought_1_2_1_0', 'retry'),
      thought('relay:r-1:40:thought_1_2_1_1', ' again'),
      thought('relay:r-1:41:thought_1_3_0', 'next')
    ]
    using dir = mkdtempDisposableSync(join(tmpdir(), 'orca-kimi-step-'))
    const filename = join(dir.path, 'journal.db')
    let db = openDb(rows, [], filename)
    try {
      const hydrate = () =>
        readJournalDomainHistoryPage(db, { sessionId: 'chat', direction: 'hydrate' }).page
      expect(runJournalTransaction(db, compactKimiReasoningPage).more).toBe(true)
      expect(hydrate().items.length).toBeLessThan(rows.length)
      const partial = readJournalDomainHistoryPage(db, {
        sessionId: 'chat',
        direction: 'tail',
        limit: 4
      }).page
      expect(partial.items[0]?.body).toMatchObject({ blocks: [{ type: 'text', text: '考' }] })
      db.close()
      db = new Database(filename)
      let more = true
      for (let i = 0; more && i < text.length; i++) {
        more = runJournalTransaction(db, compactKimiReasoningPage).more
      }
      expect(more).toBe(false)
      expect(
        hydrate()
          .items.slice(2)
          .map(({ body }) => body.kind === 'message' && body.blocks)
      ).toEqual([
        [{ type: 'text', text }],
        [{ type: 'text', text: 'retry again' }],
        [{ type: 'text', text: 'next' }]
      ])
      expect(
        readJournalDomainHistoryPage(db, {
          sessionId: 'chat',
          direction: 'before',
          cursor: partial.window.nextCursor
        })
      ).toMatchObject({ ok: false, reset: 'cursor_compacted' })
      expect(
        readJournalDomainHistoryPage(db, {
          sessionId: 'chat',
          direction: 'after',
          cursor: partial.liveCursor
        })
      ).toMatchObject({ ok: false, reset: 'cursor_compacted' })
    } finally {
      db.close()
    }
  })

  it('retries a completed Kimi step held by a fork after the scan finishes and the journal reopens', () => {
    using dir = mkdtempDisposableSync(join(tmpdir(), 'orca-kimi-fork-'))
    const filename = join(dir.path, 'journal.db')
    const pieces = Array.from({ length: 100 }, (_, i) => `${i} `)
    const rows = [
      user('u'),
      kimiTurn,
      ...pieces.map((part, i) => thought(`thought_1_2_${i}`, part))
    ]
    let db = openDb(rows, [], filename)
    try {
      const forks = new JournalForkStages(db, dir.path)
      const hold = forks.apply({ kind: 'fork-source-hold', sessionId: 'chat' }, 1)
      if (!hold || !('token' in hold)) {
        throw new Error('missing fork hold')
      }
      const drain = () => {
        for (let i = 0; i < pieces.length; i++) {
          const page = runJournalTransaction(db, compactKimiReasoningPage)
          if (!page.more) {
            return
          }
        }
        throw new Error('Kimi compaction did not yield')
      }
      const items = () =>
        readJournalDomainHistoryPage(db, { sessionId: 'chat', direction: 'hydrate' }).page.items
      const before = items()
      drain()
      expect(items()).toEqual(before)
      forks.apply({ kind: 'fork-source-release', token: hold.token }, 2)
      db.close()
      db = new Database(filename)
      drain()
      expect(
        items()
          .slice(2)
          .map((item) => item.body)
      ).toEqual([
        { kind: 'message', role: 'reasoning', blocks: [{ type: 'text', text: pieces.join('') }] }
      ])
    } finally {
      db.close()
    }
  })

  it('pages back through a read-only journal predating Kimi compaction', () => {
    using dir = mkdtempDisposableSync(join(tmpdir(), 'orca-old-history-'))
    const filename = join(dir.path, 'journal.db')
    const writer = openDb([user('first'), user('second'), user('third')], [], filename)
    writer.exec('ALTER TABLE journal_items DROP COLUMN kimi_compacted_through')
    writer.close()
    const db = new Database(filename, { readonly: true })
    try {
      const tail = readJournalDomainHistoryPage(db, {
        sessionId: 'chat',
        direction: 'tail',
        limit: 1
      })
      const earlier = readJournalDomainHistoryPage(db, {
        sessionId: 'chat',
        direction: 'before',
        cursor: tail.page.window.nextCursor
      })
      expect(earlier.ok).toBe(true)
      expect(earlier.page.items.map((item) => item.itemId)).toEqual(['first', 'second'])
    } finally {
      db.close()
    }
  })

  it('keeps a 114-row crossing sequence group on hydrate after newer rows and pages older cleanly', () => {
    const olderRows: SequencedRow[] = Array.from({ length: 5 }, (_, i) => ({
      ...user(`old-${i}`),
      sequence: i + 1
    }))
    const batchRows: SequencedRow[] = Array.from({ length: 114 }, (_, i) => ({
      ...reply(`batch-${i}`, THREAD, 128),
      sequence: 10,
      sequenceIndex: i
    }))
    const newerRows: SequencedRow[] = [
      { ...user('sent-user'), sequence: 11 },
      ...Array.from({ length: 10 }, (_, i) => ({
        ...turn(`sent-turn-${i}`, 'sent-user'),
        sequence: 12 + i
      }))
    ]
    const db = openSequencedDb([...olderRows, ...batchRows, ...newerRows])
    try {
      const hydrate = readJournalDomainHistoryPage(db, {
        sessionId: target.sessionId,
        direction: 'hydrate'
      })
      expect(hydrate.ok).toBe(true)
      if (!hydrate.ok) {
        return
      }
      expect(hydrate.page.items).toHaveLength(batchRows.length + newerRows.length)
      expect(hydrate.page.items.map((item) => item.itemId)).toEqual([
        ...batchRows.map((row) => row.itemId),
        ...newerRows.map((row) => row.itemId)
      ])
      expect(hydrate.page.hasOlder).toBe(true)
      expect(hydrate.page.window.nextCursor).toEqual({ epoch: 'epoch', sequence: 10 })

      const earlier = readJournalDomainHistoryPage(db, {
        sessionId: target.sessionId,
        direction: 'before',
        cursor: hydrate.page.window.nextCursor
      })
      expect(earlier.ok).toBe(true)
      if (!earlier.ok) {
        return
      }
      expect(earlier.page.items.map((item) => item.itemId)).toEqual(
        olderRows.map((row) => row.itemId)
      )
      expect(earlier.page.hasOlder).toBe(false)
      const combined = [...earlier.page.items, ...hydrate.page.items].map((item) => item.itemId)
      expect(new Set(combined).size).toBe(combined.length)
      expect(combined).toEqual([...olderRows, ...batchRows, ...newerRows].map((row) => row.itemId))
    } finally {
      db.close()
    }
  })
})

type HistoryPage = Extract<JournalSqlPointReadResult, { kind: 'history-items' }>

describe('the people a page names', () => {
  it('skips an odd asker instead of failing the read, and keeps the newest name', () => {
    const asked = (itemId: string, asker: unknown): Row => {
      const row = user(itemId)
      return { ...row, body: Object.assign({}, row.body, { asker }) }
    }
    const slack = (userId: unknown, name?: unknown) => ({ source: 'slack', userId, name })
    const db = openDb(
      [
        asked('a', slack('U1', 'Old name')),
        asked('b', slack('U1', 'New name')),
        asked('c', slack('U1', '  ')),
        asked('d', 'not an object'),
        asked('e', slack({ id: 'U2' }, 'Object id')),
        asked('f', slack('U3', ['List name'])),
        asked('g', { source: 'plugin', userId: 'jo', name: 'Jo' }),
        asked('h', { source: 'github', userId: 'octo', name: 'Octo' })
      ],
      [asked('i', slack('U9', 'Hidden'))]
    )
    try {
      const result = readJournalDomainHistoryPage(db, { sessionId: 'chat', direction: 'hydrate' })
      expect(result.ok && result.page.askers).toEqual([
        { id: 'person:jo', name: 'Jo' },
        { id: 'U1', name: 'New name' },
        { id: 'U3' }
      ])
    } finally {
      db.close()
    }
  })
})
