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
import {
  AGENT_SESSION_HYDRATE_MAX_OWN_ROWS,
  AGENT_SESSION_INITIAL_HISTORY_LIMIT
} from '#shared/agent-session/agent-session-wire'
import { INITIAL_HISTORY_PAGE_CONTENT_BUDGET_BYTES } from '../../agent-session-wire/publication/history/agent-session-history-page-bounds'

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

describe('initial client tail sizing and boundary turn preservation', () => {
  const toolRow = (itemId: string, turnItemId: string, bytes = 16): Row => ({
    itemId,
    turnScope: inTurn(turnItemId),
    body: {
      kind: 'tool-call',
      name: 'Bash',
      input: { cmd: itemId },
      state: 'completed',
      output: { head: 'x'.repeat(bytes), byteLength: bytes, digest: 'd', truncated: false }
    }
  })

  it('reuses hydrate turn targeting only on initial every-agent client tail with explicit initial limit', () => {
    const rows: Row[] = []
    for (let t = 0; t < 12; t += 1) {
      rows.push(user(`u-${t}`), turn(`t-${t}`, `u-${t}`))
      for (let c = 0; c < 10; c += 1) {
        rows.push(toolRow(`tool-${t}-${c}`, `t-${t}`))
      }
      rows.push(reply(`r-${t}`, inTurn(`t-${t}`)))
    }
    const db = openDb(rows)
    try {
      const initialTail = readJournalDomainHistoryPage(db, {
        sessionId: target.sessionId,
        direction: 'tail',
        limit: AGENT_SESSION_INITIAL_HISTORY_LIMIT
      })
      expect(initialTail.ok).toBe(true)
      if (!initialTail.ok) {
        return
      }
      expect(initialTail.page.direction).toBe('tail')
      expect(initialTail.page.items.length).toBeGreaterThan(AGENT_SESSION_INITIAL_HISTORY_LIMIT)
      const turnMarkers = initialTail.page.items.filter((item) => item.body.kind === 'turn')
      expect(turnMarkers.length).toBe(10)

      const excluded = [
        readJournalDomainHistoryPage(db, {
          sessionId: target.sessionId,
          direction: 'tail',
          limit: AGENT_SESSION_INITIAL_HISTORY_LIMIT,
          reader: { form: 'bounded' }
        }),
        readJournalDomainHistoryPage(db, {
          sessionId: target.sessionId,
          direction: 'tail',
          limit: AGENT_SESSION_INITIAL_HISTORY_LIMIT,
          scope: 'own-agent'
        }),
        readJournalDomainHistoryPage(db, {
          sessionId: target.sessionId,
          direction: 'tail',
          limit: AGENT_SESSION_INITIAL_HISTORY_LIMIT,
          rowReplay: true
        }),
        readJournalDomainHistoryPage(db, {
          sessionId: target.sessionId,
          direction: 'tail',
          limit: 40
        }),
        readJournalDomainHistoryPage(db, {
          sessionId: target.sessionId,
          direction: 'tail'
        })
      ]
      for (const res of excluded) {
        expect(res.ok).toBe(true)
        if (res.ok) {
          expect(res.page.items.length).toBeLessThanOrEqual(AGENT_SESSION_INITIAL_HISTORY_LIMIT)
        }
      }

      const beforeRes = readJournalDomainHistoryPage(db, {
        sessionId: target.sessionId,
        direction: 'before',
        cursor: initialTail.page.window.nextCursor,
        limit: AGENT_SESSION_INITIAL_HISTORY_LIMIT
      })
      expect(beforeRes.ok).toBe(true)
      if (beforeRes.ok) {
        expect(beforeRes.page.direction).toBe('before')
        expect(beforeRes.page.items.length).toBeLessThanOrEqual(AGENT_SESSION_INITIAL_HISTORY_LIMIT)
      }
    } finally {
      db.close()
    }
  })

  it('extends initial tail cut to the boundary turn marker and keeps partial page when unavailable or oversized', () => {
    const rows: Row[] = [user('u-boundary'), turn('t-boundary', 'u-boundary')]
    for (let c = 0; c < 15; c += 1) {
      rows.push(toolRow(`b-tool-${c}`, 't-boundary'))
    }
    for (let t = 0; t < 10; t += 1) {
      rows.push(user(`u-${t}`), turn(`t-${t}`, `u-${t}`))
      for (let c = 0; c < 4; c += 1) {
        rows.push(toolRow(`tool-${t}-${c}`, `t-${t}`))
      }
      rows.push(reply(`r-${t}`, inTurn(`t-${t}`)))
    }
    const db = openDb(rows)
    try {
      const res = readJournalDomainHistoryPage(db, {
        sessionId: target.sessionId,
        direction: 'tail',
        limit: AGENT_SESSION_INITIAL_HISTORY_LIMIT
      })
      expect(res.ok).toBe(true)
      if (!res.ok) {
        return
      }
      // 10 newer turns have 70 own rows; 5 more rows land inside t-boundary -> cut extends to t-boundary!
      expect(res.page.items[0]?.itemId).toBe('t-boundary')
      expect(res.page.items.some((item) => item.itemId === 'b-tool-0')).toBe(true)
      expect(res.page.hasOlder).toBe(true)
    } finally {
      db.close()
    }

    // Missing/hidden boundary turn marker retains a valid partial page without throwing.
    const orphanRows: Row[] = []
    for (let c = 0; c < 10; c += 1) {
      orphanRows.push(toolRow(`orphan-${c}`, 't-missing'))
    }
    for (let t = 0; t < 10; t += 1) {
      orphanRows.push(user(`u-${t}`), turn(`t-${t}`, `u-${t}`), reply(`r-${t}`, inTurn(`t-${t}`)))
    }
    // Add extra rows so total exceeds 75 while boundary is in t-missing.
    for (let i = 0; i < 40; i += 1) {
      orphanRows.push(toolRow(`pad-${i}`, 't-9'))
    }
    const missingDb = openDb(orphanRows)
    try {
      const res = readJournalDomainHistoryPage(missingDb, {
        sessionId: target.sessionId,
        direction: 'tail',
        limit: AGENT_SESSION_INITIAL_HISTORY_LIMIT
      })
      expect(res.ok).toBe(true)
      if (res.ok) {
        expect(res.page.items.length).toBeGreaterThanOrEqual(AGENT_SESSION_INITIAL_HISTORY_LIMIT)
        expect(res.page.items.some((item) => item.itemId === 't-missing')).toBe(false)
      }
    } finally {
      missingDb.close()
    }

    // Exceeding max-own rows retains the valid partial page without exceeding AGENT_SESSION_HYDRATE_MAX_OWN_ROWS.
    const hugeTurnRows: Row[] = [user('u-huge'), turn('t-huge', 'u-huge')]
    for (let c = 0; c < AGENT_SESSION_HYDRATE_MAX_OWN_ROWS + 10; c += 1) {
      hugeTurnRows.push(toolRow(`huge-${c}`, 't-huge'))
    }
    for (let t = 0; t < 10; t += 1) {
      hugeTurnRows.push(user(`u-${t}`), turn(`t-${t}`, `u-${t}`), reply(`r-${t}`, inTurn(`t-${t}`)))
    }
    const hugeDb = openDb(hugeTurnRows)
    try {
      const res = readJournalDomainHistoryPage(hugeDb, {
        sessionId: target.sessionId,
        direction: 'tail',
        limit: AGENT_SESSION_INITIAL_HISTORY_LIMIT
      })
      expect(res.ok).toBe(true)
      if (res.ok) {
        expect(res.page.items.some((item) => item.itemId === 't-huge')).toBe(false)
        expect(res.page.items.length).toBeLessThanOrEqual(AGENT_SESSION_HYDRATE_MAX_OWN_ROWS)
      }
    } finally {
      hugeDb.close()
    }

    // Byte-cap safety: an oversized boundary turn stays under INITIAL_HISTORY_PAGE_CONTENT_BUDGET_BYTES.
    const heavyBytes = Math.floor(INITIAL_HISTORY_PAGE_CONTENT_BUDGET_BYTES / 6)
    const byteRows: Row[] = [
      user('u-heavy'),
      turn('t-heavy', 'u-heavy'),
      ...Array.from({ length: 10 }, (_, i) => reply(`heavy-${i}`, inTurn('t-heavy'), heavyBytes)),
      ...Array.from({ length: 10 }, (_, t) => [
        user(`bu-${t}`),
        turn(`bt-${t}`, `bu-${t}`),
        reply(`br-${t}`, inTurn(`bt-${t}`), 32)
      ]).flat(),
      ...Array.from({ length: 42 }, (_, i) => toolRow(`bpad-${i}`, 'bt-9', 16))
    ]
    const byteDb = openDb(byteRows)
    try {
      const res = readJournalDomainHistoryPage(byteDb, {
        sessionId: target.sessionId,
        direction: 'tail',
        limit: AGENT_SESSION_INITIAL_HISTORY_LIMIT
      })
      expect(res.ok).toBe(true)
      if (res.ok) {
        const totalBytes = Buffer.byteLength(JSON.stringify(res.page.items), 'utf8')
        expect(totalBytes).toBeLessThanOrEqual(INITIAL_HISTORY_PAGE_CONTENT_BUDGET_BYTES + 8_192)
        expect(res.page.items.some((item) => item.itemId === 't-heavy')).toBe(false)
      }
    } finally {
      byteDb.close()
    }
  })
})
