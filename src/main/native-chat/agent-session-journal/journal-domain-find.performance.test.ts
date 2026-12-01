import { expect, it, vi } from 'vitest'
import Database from '../../sqlite/sync-database'
import { applyJournalDomainItem } from './journal-domain-item'
import { migrateJournalDomainSchema } from './journal-domain-schema'
import { readJournalFindPage } from './journal-domain-find'
import { findInStructuredAgentSession } from '../agent-session-wire/publication/history/structured-agent-session-find'
import { journalContextEpoch } from './context-epochs/journal-context-epoch'
import { JournalReaderAdmission } from './journal-sql-reader-admission'
import { journalSqlReads } from './journal-sql-reads'
import { readJournalSqlPoint, type JournalSqlPointRead } from './journal-sql-point-read'
import { NativeChatFindIndex } from '../transcript-find/native-chat-find-index'
import { NativeChatFindInputParams } from '../../../shared/rpc-contract/native-chat/native-chat-params'
import { splitStableMarkdownBlocks } from '../../../shared/native-chat/find/native-chat-find-markdown-chunks'
import {
  countNativeChatFindMatches,
  countNativeChatFindText,
  foldNativeChatFindQuery,
  nativeChatFindSegments,
  setNativeChatFindFoldObserver,
  setNativeChatFindParseObserver
} from '../../../shared/native-chat/find/native-chat-find-text'
import type { AgentJournalRenderItem } from '../../../shared/agent-session/journal/agent-session-journal-types'

const EPOCH = 'epoch'
const CTX = journalContextEpoch(EPOCH, 2)

function openDb(sessionId: string) {
  const db = new Database(':memory:')
  migrateJournalDomainSchema(db)
  db.prepare(
    `INSERT INTO journal_chat_state(session_id,workspace_id,epoch,last_sequence,highest_fence,context_boundary) VALUES(?,'w',?,0,1,2)`
  ).run(sessionId, EPOCH)
  const inTx = (fn: () => void) => {
    if (db.isTransaction) {
      return fn()
    }
    db.exec('BEGIN')
    try {
      fn()
      db.exec('COMMIT')
    } catch (e) {
      db.exec('ROLLBACK')
      throw e
    }
  }
  const writeBody = (id: string, body: AgentJournalRenderItem['body']) =>
    inTx(() =>
      applyJournalDomainItem(
        db,
        { sessionId, epoch: EPOCH },
        {
          kind: 'item',
          identity: { provider: 'orca', clientMessageId: id },
          body,
          options: { turnScope: { kind: 'thread' }, fence: 1 }
        },
        1_900_000_000_000
      )
    )
  const write = (id: string, text: string) =>
    writeBody(id, { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text }] })
  const reads = journalSqlReads(
    { point: async (r: JournalSqlPointRead) => readJournalSqlPoint(db, r) },
    sessionId
  )
  const lastSeq = () =>
    Number(
      db.prepare('SELECT last_sequence FROM journal_chat_state WHERE session_id=?').get(sessionId)!
        .last_sequence
    )
  return { db, write, writeBody, inTx, reads, lastSeq }
}

it('updates searches incrementally at N/10N, withdraws canceled reads via find-cursor, and skips excluded rows past /clear', async () => {
  for (const size of [100, 1000]) {
    const sid = `chat-${size}`
    const x = openDb(sid)
    try {
      x.inTx(() => {
        for (let i = 0; i < size; i++) {
          x.write(`r-${i}`, i === 1 ? 'Old needle' : 'A reply')
        }
      })
      const findPage = vi.fn(
        async (input: Omit<Parameters<typeof readJournalFindPage>[2], 'kind'>) =>
          readJournalFindPage(x.db, sid, { kind: 'find-page', ...input })
      )
      const r = { cursor: async () => ({ epoch: CTX, sequence: x.lastSeq() }), findPage }
      expect(await findInStructuredAgentSession(r, sid, { query: 'needle' })).toMatchObject({
        totalMatches: 1
      })
      findPage.mockClear()
      x.inTx(() => {
        x.write('r-1', 'Fixed')
        for (let rev = 0; rev < 40; rev++) {
          x.write('new', rev === 39 ? 'New needle needle' : `Draft ${rev}`)
        }
      })
      expect(await findInStructuredAgentSession(r, sid, { query: 'needle' })).toMatchObject({
        totalMatches: 2
      })
      expect(findPage.mock.calls.filter(([a]) => Array.isArray(a.changedIds))).toHaveLength(1)
    } finally {
      x.db.close()
    }
  }

  const c = openDb('cancel-chat')
  try {
    c.write('r-1', 'First needle')
    const admission = new JournalReaderAdmission(1)
    const blocker = await admission.admit()
    const kinds: string[] = []
    const r = journalSqlReads(
      {
        point: async (req: JournalSqlPointRead, opts?: { signal?: AbortSignal }) => {
          const t = await admission.admit(opts?.signal)
          kinds.push(req.operation.kind)
          try {
            return readJournalSqlPoint(c.db, req)
          } finally {
            t.consumed()
          }
        }
      },
      'cancel-chat'
    )
    const abort = new AbortController()
    let rejected = false
    const canceled = findInStructuredAgentSession(
      r,
      'cancel-chat',
      { query: 'needle' },
      abort.signal
    ).catch(() => {
      rejected = true
    })
    const next = findInStructuredAgentSession(r, 'cancel-chat', { query: 'needle' })
    await Promise.resolve()
    abort.abort()
    await canceled
    const rejectedWhileBlocked = rejected
    blocker.consumed()
    expect(await next).toMatchObject({ totalMatches: 1 })
    expect(rejectedWhileBlocked).toBe(true)
    expect(kinds).toEqual(['find-cursor', 'find-page'])
  } finally {
    c.db.close()
  }

  for (const excluded of [500, 5000]) {
    const sid = `idx-${excluded}`
    const x = openDb(sid)
    try {
      x.inTx(() => {
        for (let i = 0; i < excluded; i++) {
          x.writeBody(`r-${i}`, {
            kind: 'message',
            role: 'reasoning',
            blocks: [{ type: 'text', text: 'reasoning needle' }]
          })
        }
        x.writeBody('clear', {
          kind: 'status',
          text: 'Context cleared',
          presentation: 'context-cleared',
          contextClear: { operationId: 'c1', afterFence: 1, clearedAt: 1_900_000_000_001 }
        })
        x.write('after', 'Visible needle')
      })
      const plan = x.db
        .prepare(
          `EXPLAIN QUERY PLAN SELECT item_id FROM journal_items item INDEXED BY journal_items_searchable_position WHERE session_id=? AND epoch=? AND hidden=0 AND sequence>=0 AND sequence<=? AND item.kind='message' AND item.root=1 AND item.subagent_row=0 AND item.message_role IN ('user','assistant') ORDER BY sequence, sequence_index, ordinal LIMIT 129`
        )
        .all(sid, EPOCH, excluded + 10)
      expect(plan.map((row) => String(row.detail)).join('\n')).toContain(
        'USING INDEX journal_items_searchable_position'
      )
      expect(await findInStructuredAgentSession(x.reads, sid, { query: 'needle' })).toMatchObject({
        totalMatches: 1,
        match: { entryId: 'orca:after', occurrence: 0 }
      })
    } finally {
      x.db.close()
    }
  }
})

it('avoids zero-match depth caps, positions image-only starts, bounds growing-block N/10N work, and preserves grammar parity', async () => {
  const index = new NativeChatFindIndex([
    { entryId: 'm-10', count: 1, sequence: 10, sequenceIndex: 0 },
    { entryId: 'm-230000', count: 1, sequence: 230_000, sequenceIndex: 0 }
  ])
  expect(index.retainedBytes).toBeLessThan(1024)
  expect(
    index.select({ query: 'needle', start: { entryId: 'img', occurrence: 0, sequence: 50_000 } })
  ).toMatchObject({ activeIndex: 1, match: { entryId: 'm-230000', occurrence: 0 } })
  const imgDb = openDb('image-start')
  try {
    imgDb.write('m1', 'First needle')
    imgDb.writeBody('img', {
      kind: 'message',
      role: 'user',
      blocks: [{ type: 'text', text: '   ' }]
    })
    imgDb.write('m3', 'Later needle')
    expect(
      await findInStructuredAgentSession(imgDb.reads, 'image-start', {
        query: 'needle',
        start: { entryId: 'orca:img', occurrence: 0 }
      })
    ).toMatchObject({ activeIndex: 1, match: { entryId: 'orca:m3', occurrence: 0 } })
  } finally {
    imgDb.db.close()
  }

  const workloads: [string, string, (i: number) => string][] = [
    ['plain', 'needle ', (i) => `word${i} `.repeat(32)],
    ['inline-html', 'needle ', (i) => `<b>word${i}</b> `.repeat(5)],
    ['unmatched-bt', '`needle ', (i) => `plain${i} `.repeat(32)],
    ['fenced', '```ts\nconst needle = 1\n', (i) => `const v${i} = ${i}\n`]
  ]
  for (const [name, initial, append] of workloads) {
    const metrics: [number, number][] = []
    for (const steps of [40, 400]) {
      const sid = `grow-${name}-${steps}`
      const x = openDb(sid)
      try {
        let body = initial
        x.write('s1', body)
        expect(await findInStructuredAgentSession(x.reads, sid, { query: 'needle' })).toMatchObject(
          { totalMatches: 1 }
        )
        let parsed = 0
        let folded = 0
        setNativeChatFindParseObserver((n) => (parsed += n))
        setNativeChatFindFoldObserver((n) => (folded += n))
        for (let i = 1; i <= steps; i++) {
          body += append(i)
          x.write('s1', body)
          expect(
            await findInStructuredAgentSession(x.reads, sid, { query: 'needle' })
          ).toMatchObject({ totalMatches: 1 })
        }
        metrics.push([parsed, folded])
      } finally {
        setNativeChatFindParseObserver(null)
        setNativeChatFindFoldObserver(null)
        x.db.close()
      }
    }
    expect(metrics[1]![1] / Math.max(1, metrics[0]![1])).toBeLessThan(20)
    expect(metrics[1]![0] / Math.max(1, metrics[0]![0])).toBeLessThan(20)
  }

  const spaceMsg = {
    id: 's',
    role: 'assistant' as const,
    source: 'transcript' as const,
    timestamp: 1,
    blocks: [{ type: 'text' as const, text: `needle${' '.repeat(50_000)}x` }]
  }
  expect(countNativeChatFindText(spaceMsg, foldNativeChatFindQuery('needle'))).toBe(1)
  expect(
    splitStableMarkdownBlocks(
      `<details>\n\n${Array.from({ length: 1000 }, (_, i) => `p${i}`).join('\n\n')}\n\n</details>`
    ).length
  ).toBeGreaterThan(100)
  expect(
    countNativeChatFindMatches(
      `${'x'.repeat(4095)}\u{10400}${'y'.repeat(10)}`,
      foldNativeChatFindQuery('\u{10428}')
    )
  ).toBe(1)
  expect(nativeChatFindSegments('```Math\nneedle\n```')).toEqual(['needle'])
  expect(nativeChatFindSegments('```math\n\\alpha\n```')).toEqual([])
  expect(nativeChatFindSegments(`- item: ${'x'.repeat(70)}`).join('')).toContain('item: xxx')
  expect(nativeChatFindSegments('你好**needle。**你好')).toEqual(['你好', 'needle。', '你好'])
  expect(nativeChatFindSegments('https://example.com/foo。next')).toEqual([
    'https://example.com/foo',
    '。',
    'next'
  ])
  expect(
    nativeChatFindSegments('Hi [Bot: Helper](bot-chat:b1/abcdefghi) <b>now</b>').join(' ')
  ).toContain('@Helper')
  expect(NativeChatFindInputParams.safeParse({ query: '界'.repeat(700) }).success).toBe(false)
  expect(NativeChatFindInputParams.safeParse({ query: '界'.repeat(600) }).success).toBe(true)
})
