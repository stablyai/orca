import { serialize } from 'node:v8'
import { describe, expect, it, vi } from 'vitest'
import Database from '../../../sqlite/sync-database'
import type {
  AgentJournalItemBody,
  AgentJournalRenderItem
} from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentJournalTurnScope } from '../../../../shared/agent-session/journal/agent-session-journal-turn-scope'
import { migrateJournalDomainSchema } from '../database/journal-domain-schema'
import { writeJournalDomainCurrentItem } from '../items/journal-domain-current-item'
import { runJournalTransaction } from '../database/journal-database'
import { journalSqlReads } from '../journal-sql-reads'
import { readJournalSqlPoint, type JournalSqlPointReadResult } from '../journal-sql-point-read'
import type { JournalSqlPointRead } from '../journal-sql-point-read-types'
import { journalSqlFailure, restoreJournalSqlFailure } from '../sql-writer/journal-sql-failure'
import { createJournalHistoryItems, type JournalHistoryItem } from './journal-history-items'
import { journalKeyBatches } from './journal-key-batches'
import { readJournalDomainHistoryPage } from './journal-domain-history-page'
import { BOUNDED_FRAME_CONTENT_BUDGET_BYTES } from '../../agent-session-wire/publication/history/agent-session-history-page-bounds'
import { BOUNDED_FRAME_ROW_BYTES } from '../../agent-session-wire/publication/history/agent-session-bounded-frame-item'
import { selectJournalDomainHistoryWindow } from './journal-domain-history-window'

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

function openDb(rows: readonly Row[], hidden: readonly Row[] = []): Database.Database {
  const db = new Database(':memory:')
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

  it('refuses to adopt a read entry that grew past 16 MiB after the read', async () => {
    const { reads } = pagedReads(openDb([reply('a', THREAD)]))
    const [entry] = await reads.historyItems(['a'])
    const journal = createJournalHistoryItems()

    entry!.item = { ...entry!.item!, body: reply('a', THREAD, 16 * MiB).body }

    expect(() => journal.adopt([entry!])).toThrow('history-workspace-too-large')
  })

  it('refuses to adopt an entry no reader measured once it is past 16 MiB', () => {
    const { body } = reply('a', THREAD, 16 * MiB)
    const entry: JournalHistoryItem = {
      key: 'a',
      canonicalItemId: 'a',
      item: { itemId: 'a', revision: 1, sequence: 1, observedAt: 1, body },
      removed: false
    }

    expect(() => createJournalHistoryItems().adopt([entry])).toThrow('history-workspace-too-large')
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

  it('refuses past 16 MiB across pages', async () => {
    const rows = Array.from({ length: 9 }, (_, index) => reply(`big${index}`, THREAD, 1.9 * MiB))
    const { reads, pages } = pagedReads(openDb(rows))

    await expect(reads.historyItems(rows.map((row) => row.itemId))).rejects.toThrow(
      'history-workspace-too-large'
    )
    expect(pages).toHaveLength(8)
  })

  it('ships a lone entry past the page budget whole in its own page', async () => {
    const { reads, pages } = pagedReads(
      openDb([reply('small', THREAD), reply('huge', THREAD, 3 * MiB), reply('after', THREAD)])
    )

    const items = await reads.historyItems(['small', 'huge', 'after'])

    expect(items.map(({ key }) => key)).toEqual(['small', 'huge', 'after'])
    expect(pages.map((page) => page.items.map(({ key }) => key))).toEqual([
      ['small'],
      ['huge'],
      ['after']
    ])
  })

  it('sends a key over 1 MiB alone and still answers it', async () => {
    const large = 'k'.repeat(MiB + 1)
    expect([...journalKeyBatches(['a', large, 'b'])]).toEqual([['a'], [large], ['b']])
    const { reads, pages } = pagedReads(openDb([reply('a', THREAD), reply('b', THREAD)]))

    const items = await reads.historyItems(['a', large, 'b'])

    expect(shape(items)).toEqual([
      { key: 'a', canonicalItemId: 'a', itemId: 'a', removed: false },
      { key: large, canonicalItemId: large, itemId: null, removed: false },
      { key: 'b', canonicalItemId: 'b', itemId: 'b', removed: false }
    ])
    expect(pages).toHaveLength(3)
  })

  it('batches at 1,024 keys and 1 MiB of keys', () => {
    const many = Array.from({ length: 2_500 }, (_, index) => `key-${index}`)
    expect([...journalKeyBatches(many)].map((batch) => batch.length)).toEqual([1_024, 1_024, 452])
    const wide = Array.from({ length: 5 }, (_, index) => `${index}`.repeat(300_000))
    expect([...journalKeyBatches(wide)].map((batch) => batch.length)).toEqual([3, 2])
  })

  it('rejects an already-aborted read of no keys', async () => {
    const { reads } = pagedReads(openDb([]))
    await expect(reads.historyItems([], { signal: AbortSignal.abort() })).rejects.toMatchObject({
      name: 'AbortError'
    })
  })

  it('stops at the next page once aborted, as an abort rather than a reader failure', async () => {
    const controller = new AbortController()
    const { reads, pages } = pagedReads(
      openDb([reply('big1', THREAD, 1.5 * MiB), reply('big2', THREAD, 1.5 * MiB)]),
      () => controller.abort()
    )

    await expect(
      reads.historyItems(['big1', 'big2'], { signal: controller.signal })
    ).rejects.toMatchObject({ name: 'AbortError' })
    expect(pages).toHaveLength(1)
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

  it.each([
    ['no keys', { keys: [], openers: 0, remainingBytes: MiB }],
    ['1,025 keys', { keys: Array.from({ length: 1_025 }, String), openers: 0, remainingBytes: 0 }],
    ['a key that is not a string', { keys: [1], openers: 0, remainingBytes: 0 }],
    ['more openers than keys', { keys: ['a'], openers: 2, remainingBytes: 0 }],
    ['negative openers', { keys: ['a'], openers: -1, remainingBytes: 0 }],
    ['a fractional budget', { keys: ['a'], openers: 0, remainingBytes: 1.5 }],
    ['a budget past 16 MiB', { keys: ['a'], openers: 0, remainingBytes: 16 * MiB + 1 }]
  ])(
    'the reader refuses a request with %s, and the refusal survives transport',
    (_label, request) => {
      const db = openDb([reply('a', THREAD)])
      const operation = JSON.parse(JSON.stringify({ kind: 'history-items', ...request }))

      let refusal: unknown
      try {
        readJournalSqlPoint(db, { sessionId: target.sessionId, operation })
      } catch (error) {
        refusal = restoreJournalSqlFailure(journalSqlFailure(error))
      }
      expect(refusal).toMatchObject({ message: 'journal history-items request is malformed' })
    }
  )

  it('the reader refuses an entry past the remaining budget, and the refusal survives transport', () => {
    let refusal: unknown
    try {
      readJournalSqlPoint(openDb([reply('big', THREAD, 2 * MiB)]), {
        sessionId: target.sessionId,
        operation: { kind: 'history-items', keys: ['big'], openers: 0, remainingBytes: MiB }
      })
    } catch (error) {
      refusal = restoreJournalSqlFailure(journalSqlFailure(error))
    }
    expect(refusal).toMatchObject({ message: 'history-workspace-too-large' })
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
  const countBodyReads = <T>(
    db: Database.Database,
    run: () => T
  ): { result: T; decodedIds: string[] } => {
    const decodedIds: string[] = []
    const originalPrepare = db.prepare.bind(db)
    const wrapped = new Set<object>()
    const spies: { mockRestore: () => void }[] = []
    const prepareSpy = vi.spyOn(db, 'prepare').mockImplementation((sql: string) => {
      const stmt = originalPrepare(sql)
      if (!sql.includes('AS client_json') || !sql.includes('json_each') || wrapped.has(stmt)) {
        return stmt
      }
      wrapped.add(stmt)
      const originalIterate = stmt.iterate.bind(stmt)
      spies.push(
        vi.spyOn(stmt, 'iterate').mockImplementation((...args) => {
          const iter = originalIterate(...args)
          return (function* () {
            for (const row of iter) {
              decodedIds.push(String(row.item_id))
              yield row
            }
          })()
        })
      )
      return stmt
    })
    try {
      return { result: run(), decodedIds }
    } finally {
      prepareSpy.mockRestore()
      for (const spy of spies) {
        spy.mockRestore()
      }
    }
  }

  const exactBoundedReply = (
    itemId: string,
    sequence: number,
    observedAt: number,
    targetBytes = BOUNDED_FRAME_ROW_BYTES
  ): SequencedRow => {
    const base: AgentJournalRenderItem = {
      itemId,
      revision: 1,
      sequence,
      observedAt,
      body: {
        kind: 'message',
        role: 'assistant',
        state: 'completed',
        blocks: [{ type: 'text', text: '' }]
      },
      turnScope: THREAD
    }
    const pad = targetBytes - Buffer.byteLength(JSON.stringify(base), 'utf8')
    return { ...reply(itemId, THREAD, pad), sequence }
  }

  const readBoundedQueued = (db: Database.Database, itemId: string) =>
    countBodyReads(db, () =>
      readJournalDomainHistoryPage(db, {
        sessionId: target.sessionId,
        direction: 'hydrate',
        reader: { form: 'bounded', queuedImages: { ids: [[itemId, false]], imageIds: [] } }
      })
    )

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

  it('enforces the strict 1 MiB tail budget for singleton rows while still admitting a fitting crossing group', () => {
    const db = openSequencedDb(
      Array.from({ length: 5 }, (_, i) => ({
        ...reply(`big-${i}`, THREAD, 300 * 1024),
        sequence: i + 1
      }))
    )
    try {
      const hydrate = readJournalDomainHistoryPage(db, {
        sessionId: target.sessionId,
        direction: 'hydrate'
      })
      expect(hydrate.ok).toBe(true)
      if (!hydrate.ok) {
        return
      }
      expect(hydrate.page.items.map((item) => item.itemId)).toEqual(['big-2', 'big-3', 'big-4'])
      expect(Buffer.byteLength(JSON.stringify(hydrate.page.items), 'utf8')).toBeLessThanOrEqual(MiB)
      expect(hydrate.page.hasOlder).toBe(true)
      expect(hydrate.page.window.nextCursor).toEqual({ epoch: 'epoch', sequence: 3 })

      const earlier = readJournalDomainHistoryPage(db, {
        sessionId: target.sessionId,
        direction: 'before',
        cursor: hydrate.page.window.nextCursor
      })
      expect(earlier.ok).toBe(true)
      if (!earlier.ok) {
        return
      }
      expect(earlier.page.items.map((item) => item.itemId)).toEqual(['big-0', 'big-1'])
      expect(earlier.page.hasOlder).toBe(false)
    } finally {
      db.close()
    }
  })

  it('rejects an over-budget 114-row crossing group with zero wasted body reads on queuedImages and legacy readers', () => {
    const olderRows: SequencedRow[] = Array.from({ length: 5 }, (_, i) => ({
      ...user(`old-${i}`),
      sequence: i + 1
    }))
    const overBudgetBatch: SequencedRow[] = Array.from({ length: 114 }, (_, i) => ({
      ...reply(`batch-${i}`, THREAD, 10 * 1024),
      sequence: 10,
      sequenceIndex: i
    }))
    const newerRows: SequencedRow[] = [
      { ...user('sent-user'), sequence: 11 },
      { ...turn('sent-turn', 'sent-user'), sequence: 12 }
    ]

    const db = openSequencedDb([...olderRows, ...overBudgetBatch, ...newerRows])
    try {
      const queuedClient = countBodyReads(db, () =>
        readJournalDomainHistoryPage(db, {
          sessionId: target.sessionId,
          direction: 'hydrate',
          reader: {
            form: 'client',
            queuedImages: { ids: [['sent-user', false]], imageIds: [] }
          }
        })
      )
      expect(queuedClient.result.ok).toBe(true)
      if (!queuedClient.result.ok) {
        return
      }
      expect(queuedClient.result.page.items.map((item) => item.itemId)).toEqual([
        'sent-user',
        'sent-turn'
      ])
      expect(queuedClient.result.page.hasOlder).toBe(true)
      expect(queuedClient.result.page.window.nextCursor).toEqual({ epoch: 'epoch', sequence: 11 })
      expect(queuedClient.decodedIds.filter((id) => id.startsWith('batch-'))).toEqual([])
      expect([...new Set(queuedClient.decodedIds)].sort()).toEqual(['sent-turn', 'sent-user'])

      const queuedBounded = readBoundedQueued(db, 'sent-user')
      expect(queuedBounded.result.ok).toBe(true)
      if (!queuedBounded.result.ok) {
        return
      }
      expect(queuedBounded.result.page.items.map((item) => item.itemId)).toEqual([
        'sent-user',
        'sent-turn'
      ])
      expect(queuedBounded.result.page.window.nextCursor).toEqual({ epoch: 'epoch', sequence: 11 })

      db.prepare(
        'UPDATE journal_items SET wire_version = NULL, wire_bytes = NULL, wire_json = NULL'
      ).run()
      const legacyWindow = selectJournalDomainHistoryWindow(
        db,
        'item.session_id=? AND item.epoch=? AND item.hidden=0',
        [target.sessionId, target.epoch],
        Number.MAX_SAFE_INTEGER,
        50
      )
      expect(legacyWindow.every((header) => header.bytes === null)).toBe(true)
      const legacy = countBodyReads(db, () =>
        readJournalDomainHistoryPage(db, {
          sessionId: target.sessionId,
          direction: 'hydrate'
        })
      )
      expect(legacy.result.ok).toBe(true)
      if (!legacy.result.ok) {
        return
      }
      expect(legacy.result.page.items.map((item) => item.itemId)).toEqual([
        'sent-user',
        'sent-turn'
      ])
      expect(legacy.result.page.hasOlder).toBe(true)
      expect(legacy.result.page.window.nextCursor).toEqual({ epoch: 'epoch', sequence: 11 })
      expect(legacy.decodedIds.filter((id) => id.startsWith('batch-'))).toEqual([])
      expect([...new Set(legacy.decodedIds)].sort()).toEqual(['sent-turn', 'sent-user'])
    } finally {
      db.close()
    }

    const fittingBatch: SequencedRow[] = Array.from({ length: 114 }, (_, i) => ({
      ...reply(`fit-${i}`, THREAD, 128),
      sequence: 10,
      sequenceIndex: i
    }))
    const fittingNewerRows: SequencedRow[] = [
      { ...user('sent-user'), sequence: 11 },
      ...Array.from({ length: 10 }, (_, i) => ({
        ...turn(`sent-turn-${i}`, 'sent-user'),
        sequence: 12 + i
      }))
    ]
    const fittingDb = openSequencedDb([...olderRows, ...fittingBatch, ...fittingNewerRows])
    try {
      const queuedFit = readJournalDomainHistoryPage(fittingDb, {
        sessionId: target.sessionId,
        direction: 'hydrate',
        reader: {
          form: 'client',
          queuedImages: { ids: [['sent-user', false]], imageIds: [] }
        }
      })
      expect(queuedFit.ok).toBe(true)
      if (!queuedFit.ok) {
        return
      }
      expect(queuedFit.page.items).toHaveLength(fittingBatch.length + fittingNewerRows.length)

      fittingDb
        .prepare(
          'UPDATE journal_items SET wire_version = NULL, wire_bytes = NULL, wire_json = NULL'
        )
        .run()
      const legacyFit = readJournalDomainHistoryPage(fittingDb, {
        sessionId: target.sessionId,
        direction: 'hydrate'
      })
      expect(legacyFit.ok).toBe(true)
      if (!legacyFit.ok) {
        return
      }
      expect(legacyFit.page.items).toHaveLength(fittingBatch.length + fittingNewerRows.length)
    } finally {
      fittingDb.close()
    }
  })

  it('stops decoding before a 114-row group when a bounded queuedImages page hits the exact budget', () => {
    const overBudgetBatch: SequencedRow[] = Array.from({ length: 114 }, (_, i) => ({
      ...reply(`batch-${i}`, THREAD, 80 * 1024),
      sequence: 10,
      sequenceIndex: i
    }))
    // 8 rows * 73,728 bytes = 589,824 bytes === BOUNDED_FRAME_CONTENT_BUDGET_BYTES.
    const exactPageRows: SequencedRow[] = Array.from({ length: 8 }, (_, i) =>
      exactBoundedReply(`fill-${i}`, 11 + i, overBudgetBatch.length + i + 1)
    )
    const db = openSequencedDb([...overBudgetBatch, ...exactPageRows])
    try {
      const storedFillBytes = db
        .prepare(
          `SELECT SUM(COALESCE(wire_bytes, octet_length(payload_json))) AS total
          FROM journal_items WHERE item_id LIKE 'fill-%'`
        )
        .get()
      expect(Number(storedFillBytes?.total)).toBe(BOUNDED_FRAME_CONTENT_BUDGET_BYTES)

      const currentBounded = readBoundedQueued(db, 'fill-0')
      expect(currentBounded.result.ok).toBe(true)
      if (!currentBounded.result.ok) {
        return
      }
      expect(currentBounded.result.page.items).toHaveLength(8)
      expect(currentBounded.result.page.window.nextCursor).toEqual({ epoch: 'epoch', sequence: 11 })
      expect(currentBounded.decodedIds.filter((id) => id.startsWith('batch-'))).toEqual([])

      db.prepare(
        'UPDATE journal_items SET wire_version = NULL, wire_bytes = NULL, wire_json = NULL'
      ).run()
      const legacyBounded = readBoundedQueued(db, 'fill-0')
      expect(legacyBounded.result.ok).toBe(true)
      if (!legacyBounded.result.ok) {
        return
      }
      expect(legacyBounded.result.page.items).toHaveLength(8)
      expect(legacyBounded.result.page.window.nextCursor).toEqual({ epoch: 'epoch', sequence: 11 })
      expect(legacyBounded.decodedIds.filter((id) => id.startsWith('batch-'))).toEqual([])
    } finally {
      db.close()
    }
  })

  it('does not reject a fitting bounded row whose stored wire_bytes equals BOUNDED_FRAME_ROW_BYTES before shortening', () => {
    // Sequence 1 has 256 identical-length text blocks + 1 short padding block + itemOwner so stored
    // wire_bytes (without itemOwner) equals BOUNDED_FRAME_ROW_BYTES (73,728), while owner hydration +
    // bounded shortening cuts all 256 blocks together, shrinking the formed item >200 bytes below 73,728.
    const blockCount = 256
    const ownerRowBase: AgentJournalRenderItem = {
      itemId: 'owned-1',
      revision: 1,
      sequence: 1,
      observedAt: 1,
      body: {
        kind: 'message',
        role: 'assistant',
        state: 'completed',
        blocks: [
          ...Array.from({ length: blockCount }, () => ({ type: 'text' as const, text: '' })),
          { type: 'text' as const, text: '' }
        ]
      },
      turnScope: THREAD
    }
    const remaining =
      BOUNDED_FRAME_ROW_BYTES - Buffer.byteLength(JSON.stringify(ownerRowBase), 'utf8')
    const perBlock = Math.floor(remaining / blockCount)
    const extra = remaining - perBlock * blockCount
    const ownedRow: SequencedRow = {
      itemId: 'owned-1',
      sequence: 1,
      turnScope: THREAD,
      body: {
        kind: 'message',
        role: 'assistant',
        state: 'completed',
        itemOwner: { botId: 'bot-1', name: 'Helper Bot' },
        blocks: [
          ...Array.from({ length: blockCount }, () => ({
            type: 'text' as const,
            text: 'x'.repeat(perBlock)
          })),
          { type: 'text' as const, text: 'y'.repeat(extra) }
        ]
      }
    }

    // Sequences 2..9: 1 small user row (~150 bytes) + 7 exact 73,728-byte rows.
    // Remaining budget is ~73,578 bytes (< 73,728), which fits the shortened owned-1 row.
    const fillerRows: SequencedRow[] = [
      { ...user('u-2'), sequence: 2 },
      ...Array.from({ length: 7 }, (_, i) => exactBoundedReply(`r-${i + 3}`, i + 3, i + 3))
    ]
    const db = openSequencedDb([ownedRow, ...fillerRows])
    try {
      const storedOwned = db
        .prepare(
          `SELECT COALESCE(wire_bytes, octet_length(payload_json)) AS stored_bytes FROM journal_items WHERE item_id = 'owned-1'`
        )
        .get()
      expect(Number(storedOwned?.stored_bytes)).toBe(BOUNDED_FRAME_ROW_BYTES)

      const page = readJournalDomainHistoryPage(db, {
        sessionId: target.sessionId,
        direction: 'hydrate',
        reader: {
          form: 'bounded',
          queuedImages: { ids: [['u-2', false]], imageIds: [] }
        }
      })
      expect(page.ok).toBe(true)
      if (!page.ok) {
        return
      }
      expect(page.page.items).toHaveLength(9)
      expect(page.page.items[0]?.itemId).toBe('owned-1')
      expect(page.page.window.nextCursor).toEqual({ epoch: 'epoch', sequence: 1 })
      expect(page.page.hasOlder).toBe(false)
    } finally {
      db.close()
    }
  })

  it('stops decoding before an unowned 114-row group when a bounded queuedImages page is 1 byte below the cap', () => {
    const overBudgetBatch: SequencedRow[] = Array.from({ length: 114 }, (_, i) => ({
      ...reply(`batch-${i}`, THREAD, 10 * 1024),
      sequence: 10,
      sequenceIndex: i
    }))
    // 7 * 73,728 + 73,727 = 589,823 bytes (1 byte below BOUNDED_FRAME_CONTENT_BUDGET_BYTES).
    const nearCapRows: SequencedRow[] = Array.from({ length: 8 }, (_, i) =>
      exactBoundedReply(
        `fill-${i}`,
        11 + i,
        overBudgetBatch.length + i + 1,
        i === 0 ? BOUNDED_FRAME_ROW_BYTES - 1 : BOUNDED_FRAME_ROW_BYTES
      )
    )
    const db = openSequencedDb([...overBudgetBatch, ...nearCapRows])
    try {
      const storedFillBytes = db
        .prepare(
          `SELECT SUM(COALESCE(wire_bytes, octet_length(payload_json))) AS total
          FROM journal_items WHERE item_id LIKE 'fill-%'`
        )
        .get()
      expect(Number(storedFillBytes?.total)).toBe(BOUNDED_FRAME_CONTENT_BUDGET_BYTES - 1)

      const nearCapBounded = readBoundedQueued(db, 'fill-0')
      expect(nearCapBounded.result.ok).toBe(true)
      if (!nearCapBounded.result.ok) {
        return
      }
      expect(nearCapBounded.result.page.items).toHaveLength(8)
      expect(nearCapBounded.result.page.window.nextCursor).toEqual({ epoch: 'epoch', sequence: 11 })
      expect(nearCapBounded.result.page.hasOlder).toBe(true)
      expect(nearCapBounded.decodedIds.filter((id) => id.startsWith('batch-'))).toEqual([])
    } finally {
      db.close()
    }
  })
})

type HistoryPage = Extract<JournalSqlPointReadResult, { kind: 'history-items' }>
