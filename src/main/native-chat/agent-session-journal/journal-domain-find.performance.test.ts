import { expect, it, onTestFinished, vi } from 'vitest'
import Database from '../../sqlite/sync-database'
import { runJournalTransaction } from './database/journal-database'
import { applyJournalDomainItem } from './journal-domain-item'
import { migrateJournalDomainSchema } from './journal-domain-schema'
import { countNativeChatFindIncremental } from '../../../shared/native-chat/find/native-chat-find-incremental'
import type { JournalFindPageRequest } from './journal-find-contract'
import { readJournalFindPageInScope } from './journal-domain-find'
import { readJournalSqlProjection } from './journal-sql-read-transaction'
import { findInStructuredAgentSession } from '../agent-session-wire/publication/history/structured-agent-session-find'
import { journalContextEpoch } from './context-epochs/journal-context-epoch'
import { JournalReaderAdmission } from './journal-sql-reader-admission'
import { journalSqlReads } from './journal-sql-reads'
import { readJournalSqlPoint, type JournalSqlPointRead } from './journal-sql-point-read'
import { NativeChatFindIndex } from '../transcript-find/native-chat-find-index'
import {
  nativeChatFindSegments,
  setNativeChatFindFoldObserver,
  setNativeChatFindParseObserver
} from '../../../shared/native-chat/find/native-chat-find-text'
import type { AgentJournalRenderItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
const EPOCH = 'epoch'
const CTX = journalContextEpoch(EPOCH, 2)
function openDb(sessionId: string) {
  const db = new Database(':memory:')
  onTestFinished(() => db.close())
  migrateJournalDomainSchema(db)
  db.prepare(
    `INSERT INTO journal_chat_state(session_id,workspace_id,epoch,last_sequence,highest_fence,context_boundary) VALUES(?,'w',?,0,1,2)`
  ).run(sessionId, EPOCH)
  const writeBody = (id: string, body: AgentJournalRenderItem['body']) =>
    runJournalTransaction(db, () =>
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
  const revision = () => ({
    epoch: CTX,
    sequence: Number(
      db.prepare('SELECT last_sequence FROM journal_chat_state').get()!.last_sequence
    )
  })
  const page = (input: Partial<JournalFindPageRequest> = {}) =>
    readJournalSqlProjection(db, sessionId, (scope) =>
      readJournalFindPageInScope(scope, {
        kind: 'find-page',
        revision: revision(),
        query: 'needle',
        afterOrdinal: -1,
        ...input
      })
    )
  const search = (start?: { entryId: string; occurrence: number }) =>
    findInStructuredAgentSession(reads, sessionId, { query: 'needle', start })
  return { db, write, writeBody, page, revision, search }
}

it('updates searches incrementally at N/10N, withdraws canceled reads via find-cursor, and skips excluded rows past /clear', async () => {
  for (const size of [100, 1000]) {
    const sid = `chat-${size}`
    const x = openDb(sid)
    for (let i = 0; i < size; i++) {
      x.write(`r-${i}`, i === 1 ? 'Old needle' : 'A reply')
    }
    const findPage = vi.fn(async (input: Partial<JournalFindPageRequest>) => x.page(input))
    const r = { cursor: async () => x.revision(), findPage }
    const search = () => findInStructuredAgentSession(r, sid, { query: 'needle' })
    expect(await search()).toMatchObject({ totalMatches: 1 })
    findPage.mockClear()
    x.write('r-1', 'Fixed')
    for (let rev = 0; rev < 40; rev++) {
      x.write('new', rev === 39 ? 'New needle needle' : `Draft ${rev}`)
    }
    expect(await search()).toMatchObject({ totalMatches: 2 })
    expect(findPage.mock.calls.filter(([a]) => Array.isArray(a.changedIds))).toHaveLength(1)
  }
  const c = openDb('cancel-chat')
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
  const canceled = findInStructuredAgentSession(
    r,
    'cancel-chat',
    { query: 'needle' },
    abort.signal
  ).then(
    () => 'resolved',
    () => 'canceled'
  )
  const next = findInStructuredAgentSession(r, 'cancel-chat', { query: 'needle' })
  await Promise.resolve()
  abort.abort()
  expect(await canceled).toBe('canceled')
  blocker.consumed()
  expect(await next).toMatchObject({ totalMatches: 1 })
  expect(kinds).toEqual(['find-cursor', 'find-page'])
  for (const excluded of [500, 5000]) {
    const sid = `idx-${excluded}`
    const x = openDb(sid)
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
    const plan = x.db
      .prepare(
        `EXPLAIN QUERY PLAN SELECT item_id FROM journal_items item INDEXED BY journal_items_searchable_position WHERE session_id=? AND epoch=? AND hidden=0 AND sequence>=0 AND sequence<=? AND item.kind='message' AND item.root=1 AND item.subagent_row=0 AND item.message_role IN ('user','assistant') ORDER BY sequence, sequence_index, ordinal LIMIT 129`
      )
      .all(sid, EPOCH, excluded + 10)
    expect(plan.map((row) => String(row.detail)).join('\n')).toContain(
      'USING INDEX journal_items_searchable_position'
    )
    expect(await x.search()).toMatchObject({
      totalMatches: 1,
      match: { entryId: 'orca:after', occurrence: 0 }
    })
  }
})

it('avoids zero-match depth caps and positions image-only starts', async () => {
  const index = new NativeChatFindIndex([
    { entryId: 'm-10', count: 1, sequence: 10, sequenceIndex: 0 },
    { entryId: 'm-230000', count: 1, sequence: 230_000, sequenceIndex: 0 }
  ])
  expect(index.retainedBytes).toBeLessThan(1024)
  expect(
    index.select({ query: 'needle', start: { entryId: 'img', occurrence: 0, sequence: 50_000 } })
  ).toMatchObject({ activeIndex: 1, match: { entryId: 'm-230000', occurrence: 0 } })
  const imgDb = openDb('image-start')
  imgDb.write('m1', 'First needle')
  imgDb.writeBody('img', {
    kind: 'message',
    role: 'user',
    blocks: [{ type: 'text', text: '   ' }]
  })
  imgDb.write('m3', 'Later needle')
  expect(await imgDb.search({ entryId: 'orca:img', occurrence: 0 })).toMatchObject({
    activeIndex: 1,
    match: { entryId: 'orca:m3', occurrence: 0 }
  })
})
async function measureFindWork(run: () => void | Promise<void>): Promise<[number, number]> {
  let parsed = 0
  let folded = 0
  setNativeChatFindParseObserver((n) => (parsed += n))
  setNativeChatFindFoldObserver((n) => (folded += n))
  try {
    await run()
    return [parsed, folded]
  } finally {
    setNativeChatFindParseObserver(null)
    setNativeChatFindFoldObserver(null)
  }
}

it('advances byte-limited pages through every zero-match row', async () => {
  const { page, write } = openDb('byte-budget')
  const ids = ['orca:1', 'orca:2', 'orca:3']
  for (const id of ['1', '2', '3']) {
    write(id, 'x'.repeat(1_100_000))
  }
  const positions: (number | undefined)[] = []
  const [, folded] = await measureFindWork(() => {
    let afterPosition: JournalFindPageRequest['afterPosition']
    for (const _ of ids) {
      const result = page({ afterPosition })
      expect(result.documents).toEqual([])
      afterPosition = result.nextPosition ?? undefined
      positions.push(afterPosition?.sequence)
    }
  })
  expect(positions).toEqual([1, 2, undefined])
  expect(folded).toBe(3_300_000)
  const visit = (query: string) => {
    let afterOrdinal = -1
    return ids.flatMap(() => {
      if (afterOrdinal === Infinity) {
        return []
      }
      const result = page({ query, changedIds: ids, afterOrdinal })
      afterOrdinal = result.nextOrdinal ?? Infinity
      return result.documents.map(({ entryId }) => entryId)
    })
  }
  expect(visit('needle')).toEqual(ids)
  page({ query: 'mixed', changedIds: [ids[1]!] })
  expect([...new Set(visit('mixed'))].sort()).toEqual(ids)
})

it('keeps streamed revisions independent across Find queries', () => {
  const { page, write } = openDb('query-switch')
  const count = (query: string) => page({ query, changedIds: ['orca:reply'] }).documents[0]?.count
  write('reply', 'alpha beta')
  expect([count('alpha'), count('beta')]).toEqual([1, 1])
  write('reply', 'alpha beta alpha beta')
  expect([count('beta'), count('alpha')]).toEqual([2, 2])
})
const journalWorkloads: [string, string, (i: number) => string][] = [
  ['plain', 'needle ', (i) => `word${i} `.repeat(32)],
  ['inline-html', 'needle ', (i) => `<b>word${i}</b> `.repeat(5)],
  ['unmatched-bt', '`needle ', (i) => `plain${i} `.repeat(32)],
  ['fenced', '```ts\nconst needle = 1\n', (i) => `const v${i} = ${i}\n`]
]
const table = '| header | column |\n| --- | --- |\n| '
const streamingWorkloads: [string, string, string][] = [
  ['unbroken', '', ''],
  ['list paragraph', '- ', ' '],
  ['unclosed emphasis', '**', ' '],
  ['unclosed underscore', '__', ' '],
  ['unclosed HTML', '<details>', ' '],
  ['incomplete HTML tag', '<a title="', ' '],
  ['unclosed bracket', '[', ' '],
  ['table cell', table, ' '],
  ['table rows', table, ' | value |\n| ']
]
it.each([...journalWorkloads, ...streamingWorkloads])(
  'bounds %s streaming work at N/10N',
  async (name, initial, workload) => {
    const work: [number, number][] = []
    const useJournal = typeof workload === 'function'
    for (const n of useJournal ? [40, 400] : [100, 1000]) {
      let body = useJournal ? initial : `${initial}needle${workload}`
      const key = `grow-${name}-${n}`
      const db = useJournal ? openDb(key) : null
      const find = { docKey: key, foldedQuery: 'needle', readFullText: vi.fn(() => body) }
      const check = async (delta?: string) => {
        if (db) {
          db.write('s1', body)
          expect(await db.search()).toMatchObject({ totalMatches: 1 })
        } else {
          expect(countNativeChatFindIncremental({ ...find, delta })).toBe(1)
        }
      }
      await check()
      work.push(
        await measureFindWork(async () => {
          for (let i = 1; i <= n; i += 1) {
            const delta = useJournal ? workload(i) : `${'x'.repeat(196)}${i}${workload}`
            body += delta
            await check(delta)
          }
        })
      )
      expect(find.readFullText).toHaveBeenCalledTimes(useJournal ? 0 : 1)
    }
    work[1]!.forEach((chars, i) => expect(chars).toBeLessThan(20 * Math.max(1, work[0]![i]!)))
  }
)

it('bounds malformed comments and processing instructions while preserving visible code and literal text', () => {
  expect(nativeChatFindSegments('visible <!--hidden--> `<!--code`').join('')).toBe(
    'visible  <!--code'
  )
  expect(nativeChatFindSegments('~~~html\n<!--fenced\n~~~')).toEqual(['<!--fenced'])
  for (const marker of ['<!--x ', '<?x ', '<!x', '<script', '<a x="']) {
    for (const size of [2000, 20_000]) {
      const source = `needle ${marker.repeat(size)}`
      const start = performance.now()
      expect(nativeChatFindSegments(source).join('')).toBe(source.trimEnd())
      expect(performance.now() - start).toBeLessThan(200)
    }
  }
  expect(nativeChatFindSegments('<!--'.repeat(30_000))).toEqual([])
})
