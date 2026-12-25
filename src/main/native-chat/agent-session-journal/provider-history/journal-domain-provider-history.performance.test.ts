import {
  collectProviderHistory,
  JournalProviderHistoryPages
} from './journal-provider-history-pages'
import { journalReaderReplyExceedsLimit } from '../sql-reader/journal-sql-reader-reply-limit'
import type { JournalSqlReaderOperation } from '../journal-sql-reader-protocol'
import { serialize } from 'node:v8'
import { expect, it, vi } from 'vitest'
import { readCodexHistoryJournalView } from '../../../codex/history/journal-views/codex-history-journal-view'
import { readPiHistoryJournalView } from '../../../pi/rpc/history/rpc-history-journal-view'
import { readJournalDomainClaudeIdentities } from './journal-sql-claude-identities'
import {
  PREVIEW_PREFIX,
  previewHistoryJournal,
  previewJournalDatabase,
  previewJournalReads
} from '../items/journal-preview-rows.test-support'

// #69570: replaying every preview into main stalled long chats on resume.
it('keeps attach replies proportional to identities across 50,000 rows', async () => {
  const db = previewJournalDatabase()
  try {
    db.exec(`WITH RECURSIVE rows(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM rows WHERE n<50000)
 INSERT INTO journal_items(session_id,epoch,item_id,ordinal,revision,sequence,sequence_index,owner_fence,
 kind,message_role,root,producer_agent_id,producer_attempt,placement_json,payload_json,codex_thread_id,codex_turn_id)
 SELECT 'chat','epoch',key,n,1,n,0,1,'message','assistant',n%2,
 CASE WHEN n%2=0 THEN 'helper' END,1,placement,json_patch(json_object('itemId',key,'sequence',n,'revision',1,'observedAt',n,
 'body',json_object('kind','message','role','assistant','blocks',json_array(json_object('type','text','text',printf('%0256d',n))))),placement),
 'thread',CAST(n/100 AS TEXT) FROM (SELECT n,'codex:thread:'||(n/100)||':'||n AS key,
 CASE WHEN n%2=0 THEN '{"agentId":"helper","producerKind":"agent","providerParentRef":"helper"}' ELSE '{}' END AS placement FROM rows)`)
    let bytes = 0
    let calls = 0
    const reads = previewJournalReads(db, (reply) => {
      bytes += serialize(reply).byteLength
      calls++
    })
    const journal = previewHistoryJournal(reads)
    const signal = new AbortController().signal
    const codex = await readCodexHistoryJournalView(journal, 'thread', signal, false, true)
    const pi = await readPiHistoryJournalView(journal, new Set(['pi']))
    const prepare = vi.spyOn(db, 'prepare')
    const { newest, turns } = await reads.claudeHistoryHead('claude', signal)
    const queries = prepare.mock.calls
      .map(([sql]) => sql)
      .filter((sql) => sql.includes('FROM journal_items'))
    prepare.mockRestore()
    expect(queries).toHaveLength(1)
    const plan = db.prepare(`EXPLAIN QUERY PLAN ${queries[0]}`).all(...PREVIEW_PREFIX)
    expect(plan.map((row) => row.detail).join(' ')).toContain(
      'journal_items_kind (session_id=? AND epoch=? AND kind=?)'
    )
    const identities = readJournalDomainClaudeIdentities(db, PREVIEW_PREFIX)
    bytes += serialize(identities).byteLength
    expect(calls).toBeLessThan(12)
    expect(codex.known.size).toBe(500)
    expect(pi.ownWorkSequence).toBe(0)
    expect(newest).toBeUndefined()
    expect(turns).toBe(0)
    expect(identities.parents).toHaveLength(1)
    expect(bytes).toBeLessThan(64000)
  } finally {
    db.close()
  }
})

// #69570: a single reply containing all imported IDs can permanently block catch-up.
it('keeps each history page below the real reader limit without dropping identities', async () => {
  const ids = new Set(Array.from({ length: 34000 }, (_, i) => String(i).padStart(1000, '界')))
  const pages = new JournalProviderHistoryPages()
  let id = 0
  const reader = {
    request: async (op: JournalSqlReaderOperation) => {
      if (op.kind !== 'history-page' && op.kind !== 'history-release') {
        throw new Error('unexpected operation')
      }
      const reply = pages.next(++id, op)
      expect(journalReaderReplyExceedsLimit(reply)).toBe(false)
      return reply
    }
  }
  const result = { kind: 'pi-history', history: { accounted: ids, ownWorkSequence: 8 } } as const
  const operation = {
    kind: 'point',
    request: { sessionId: 'chat', operation: { kind: 'pi-history', lineage: ['s'] } }
  } as const
  expect(journalReaderReplyExceedsLimit({ type: 'point', id: 1, result })).toBe(true)
  const first = pages.start(++id, result)
  expect(first.type).toBe('history-page')
  expect(journalReaderReplyExceedsLimit(first)).toBe(false)
  const replay = { kind: 'history-page', cursor: id, index: 0 } as const
  expect(() => pages.next(2, replay)).toThrow('invalid history page cursor')
  const initial = { id, result: Promise.resolve(first) }
  const reply = await collectProviderHistory(reader, operation, initial)
  if (reply.type !== 'point' || reply.result.kind !== 'pi-history') {
    throw new Error('missing history')
  }
  const { accounted, ownWorkSequence } = reply.result.history
  expect(ownWorkSequence).toBe(8)
  expect(accounted.size).toBe(ids.size)
  expect([...ids].every((key) => accounted.has(key))).toBe(true)
  const helpers = new Map([
    ['a', null],
    ['b', 'a']
  ])
  const providerHandle = { kind: 'codex', threadId: 't' }
  const copy = { version: 1, kind: 'native_copy', unit: 'codex-turn', agent: 'codex' }
  const origin = { providerHandle, raw: { ...copy, providerHandle, ids: ['one', ...ids, 'one'] } }
  const codex = pages.start(++id, {
    kind: 'codex-history',
    history: {
      epoch: 'epoch',
      known: ids,
      origin,
      nativePromptKeys: new Set(),
      latest: null,
      latestPosition: null,
      hasRows: true,
      importedAt: null,
      unresolvedOrigin: false,
      workingHelpers: helpers
    }
  })
  expect(codex.type).toBe('history-page')
  const merged = await collectProviderHistory(
    reader,
    {
      kind: 'point',
      request: {
        sessionId: 'chat',
        operation: { kind: 'codex-history', threadId: 't', helper: false, helperCards: true }
      }
    },
    { id, result: Promise.resolve(codex) }
  )
  if (merged.type !== 'point' || merged.result.kind !== 'codex-history') {
    throw new Error('missing history')
  }
  expect(merged.result.history.origin).toEqual(origin)
  expect(merged.result.history.known.size).toBe(ids.size)
  expect(merged.result.history.workingHelpers).toEqual(helpers)
  const cursor = ++id
  const pending = pages.start(cursor, result)
  const aborted = { id: cursor, result: Promise.resolve(pending) }
  await expect(
    collectProviderHistory(reader, operation, aborted, AbortSignal.abort())
  ).rejects.toMatchObject({ name: 'AbortError' })
  expect(() => pages.next(++id, { kind: 'history-page', cursor, index: 1 })).toThrow(
    'invalid history page cursor'
  )
  vi.useFakeTimers()
  try {
    pages.start(++id, result)
    vi.advanceTimersByTime(60001)
    expect(() => pages.next(id + 1, { kind: 'history-page', cursor: id, index: 1 })).toThrow(
      'invalid history page cursor'
    )
  } finally {
    vi.useRealTimers()
  }
})
