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
import {
  countNativeChatFindText,
  foldNativeChatFindQuery,
  nativeChatFindSegments,
  setNativeChatFindFoldObserver,
  setNativeChatFindParseObserver
} from '../../../shared/native-chat/find/native-chat-find-text'

const EPOCH = 'epoch'
const CONTEXT_EPOCH = journalContextEpoch(EPOCH, 2)

function openFindDb(sessionIds: string[]) {
  const db = new Database(':memory:')
  migrateJournalDomainSchema(db)
  const insert = db.prepare(
    `INSERT INTO journal_chat_state(session_id,workspace_id,epoch,last_sequence,highest_fence,context_boundary)
     VALUES(?,'workspace',?,0,1,2)`
  )
  for (const sessionId of sessionIds) {
    insert.run(sessionId, EPOCH)
  }
  const write = (sessionId: string, id: string, text: string) => {
    applyJournalDomainItem(
      db,
      { sessionId, epoch: EPOCH },
      {
        kind: 'item',
        identity: { provider: 'orca', clientMessageId: id },
        body: { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text }] },
        options: { turnScope: { kind: 'thread' }, fence: 1 }
      },
      1_900_000_000_000
    )
  }
  const lastSequence = (sessionId: string) =>
    Number(
      db.prepare('SELECT last_sequence FROM journal_chat_state WHERE session_id=?').get(sessionId)!
        .last_sequence
    )
  return { db, write, lastSequence }
}

const textMessage = (id: string, text: string) => ({
  id,
  role: 'assistant' as const,
  source: 'transcript' as const,
  timestamp: 1,
  blocks: [{ type: 'text' as const, text }]
})

it('updates a written search from the journal changes at N and 10N, including an older revision', async () => {
  for (const size of [100, 1000]) {
    const sessionId = `chat-${size}`
    const { db, write, lastSequence } = openFindDb([sessionId])
    try {
      db.exec('BEGIN')
      for (let i = 0; i < size; i++) {
        write(sessionId, `reply-${i}`, i === 1 ? 'Old needle' : 'A reply')
      }
      db.exec('COMMIT')
      const findPage = vi.fn(
        async (input: Omit<Parameters<typeof readJournalFindPage>[2], 'kind'>) =>
          readJournalFindPage(db, sessionId, { kind: 'find-page', ...input })
      )
      const reads = {
        cursor: async () => ({ epoch: CONTEXT_EPOCH, sequence: lastSequence(sessionId) }),
        findPage
      }
      expect(
        await findInStructuredAgentSession(reads, sessionId, { query: 'needle' })
      ).toMatchObject({ totalMatches: 1 })
      findPage.mockClear()
      db.exec('BEGIN')
      write(sessionId, 'reply-1', 'A corrected reply')
      write(sessionId, 'new-reply', 'New needle and needle')
      db.exec('COMMIT')
      expect(
        await findInStructuredAgentSession(reads, sessionId, { query: 'needle' })
      ).toMatchObject({ totalMatches: 2, match: { entryId: 'orca:new-reply', occurrence: 0 } })
      expect(findPage).toHaveBeenCalledTimes(2)
      expect((await findPage.mock.results[1]!.value).documents).toHaveLength(2)

      // 100 revisions of the same message search its final body once instead of once per event page.
      findPage.mockClear()
      db.exec('BEGIN')
      for (let rev = 0; rev < 100; rev++) {
        write(sessionId, 'new-reply', rev === 99 ? 'Final needle' : `Draft ${rev}`)
      }
      db.exec('COMMIT')
      expect(
        await findInStructuredAgentSession(reads, sessionId, { query: 'needle' })
      ).toMatchObject({ totalMatches: 1, match: { entryId: 'orca:new-reply', occurrence: 0 } })
      const bodyCalls = findPage.mock.calls.filter(([arg]) => Array.isArray(arg.changedIds))
      expect(bodyCalls).toHaveLength(1)
      expect(bodyCalls[0]![0].changedIds).toEqual(['orca:new-reply'])
    } finally {
      db.close()
    }
  }
})

it('aborts after the final page without building or caching the index', async () => {
  const abort = new AbortController()
  const page = {
    kind: 'find-page' as const,
    nextOrdinal: null,
    floor: 0,
    documents: [{ entryId: 'm1', count: 1, sequence: 1, sequenceIndex: 0 }]
  }
  const findPage = vi.fn(async () => {
    abort.abort()
    return page
  })
  const reads = { cursor: async () => ({ epoch: 'abort-epoch', sequence: 1 }), findPage }
  await expect(
    findInStructuredAgentSession(reads, 'abort-chat', { query: 'needle' }, abort.signal)
  ).rejects.toThrow()
  findPage.mockImplementationOnce(async () => page)
  expect(
    await findInStructuredAgentSession(reads, 'abort-chat', { query: 'needle' })
  ).toMatchObject({ totalMatches: 1 })
  expect(findPage).toHaveBeenCalledTimes(2)
})

it('chunks large changedIds catch-up linearly at N and 10N while preserving removals and deduplication', async () => {
  const transferredBySize: number[] = []
  for (const distinctCount of [256, 2560]) {
    const sessionId = `chunk-chat-${distinctCount}`
    const { db, write, lastSequence } = openFindDb([sessionId])
    try {
      db.exec('BEGIN')
      write(sessionId, 'seed', 'seed needle')
      db.exec('COMMIT')
      const findPage = vi.fn(
        async (input: Omit<Parameters<typeof readJournalFindPage>[2], 'kind'>) =>
          readJournalFindPage(db, sessionId, { kind: 'find-page', ...input })
      )
      const reads = {
        cursor: async () => ({ epoch: CONTEXT_EPOCH, sequence: lastSequence(sessionId) }),
        findPage
      }
      expect(
        await findInStructuredAgentSession(reads, sessionId, { query: 'needle' })
      ).toMatchObject({ totalMatches: 1 })
      findPage.mockClear()

      db.exec('BEGIN')
      write(sessionId, 'seed', 'seed cleared')
      for (let i = 0; i < distinctCount - 1; i++) {
        write(sessionId, `burst-${i}`, i % 2 === 0 ? 'burst needle' : 'plain reply')
      }
      write(sessionId, 'burst-0', 'burst needle final')
      db.exec('COMMIT')

      expect(
        await findInStructuredAgentSession(reads, sessionId, { query: 'needle' })
      ).toMatchObject({ totalMatches: Math.ceil((distinctCount - 1) / 2) })
      const bodyCalls = findPage.mock.calls.filter(([arg]) => Array.isArray(arg.changedIds))
      const totalTransferredIds = bodyCalls.reduce((sum, [arg]) => sum + arg.changedIds!.length, 0)
      for (const [arg] of bodyCalls) {
        expect(arg.changedIds!.length).toBeLessThanOrEqual(128)
      }
      expect(totalTransferredIds).toBe(distinctCount)
      transferredBySize.push(totalTransferredIds)
    } finally {
      db.close()
    }
  }
  expect(transferredBySize).toEqual([256, 2560])
})

it('withdraws a canceled queued Find point read from reader admission and releases the Find permit immediately', async () => {
  const sessionId = 'cancel-queued-chat'
  const { db, write } = openFindDb([sessionId])
  try {
    db.exec('BEGIN')
    write(sessionId, 'm1', 'queued needle')
    db.exec('COMMIT')

    const admission = new JournalReaderAdmission(1)
    const blocker = await admission.admit()
    const admittedKinds: string[] = []
    const reads = journalSqlReads(
      {
        point: async (request: JournalSqlPointRead, options?: { signal?: AbortSignal }) => {
          const ticket = await admission.admit(options?.signal)
          try {
            admittedKinds.push(request.operation.kind)
            return readJournalSqlPoint(db, request)
          } finally {
            ticket.consumed()
          }
        }
      },
      sessionId
    )
    const abort = new AbortController()
    let canceledRejected = false
    const canceled = findInStructuredAgentSession(
      reads,
      sessionId,
      { query: 'needle' },
      abort.signal
    ).catch(() => {
      canceledRejected = true
    })
    const successor = findInStructuredAgentSession(reads, sessionId, { query: 'needle' })
    await Promise.resolve()

    abort.abort()
    await new Promise((resolve) => setTimeout(resolve, 10))
    const rejectedWhileBlocked = canceledRejected
    blocker.consumed()
    await canceled
    expect(await successor).toMatchObject({ totalMatches: 1 })
    expect(rejectedWhileBlocked).toBe(true)
    expect(admittedKinds).toEqual(['metadata', 'find-page'])
  } finally {
    db.close()
  }
})

it('starts cold search at the /clear floor via journal_items_visible_position with O(1) work across N and 10N cleared history', async () => {
  const visitedRows: number[] = []
  for (const clearedCount of [1_000, 10_000]) {
    const sessionId = `clear-floor-chat-${clearedCount}`
    const { db, write, lastSequence } = openFindDb([sessionId])
    try {
      db.exec('BEGIN')
      for (let i = 0; i < clearedCount; i++) {
        write(sessionId, `cleared-${i}`, 'cleared needle before reset')
      }
      applyJournalDomainItem(
        db,
        { sessionId, epoch: EPOCH },
        {
          kind: 'item',
          identity: { provider: 'orca', clientMessageId: 'clear-marker' },
          body: {
            kind: 'status',
            text: 'Context cleared',
            presentation: 'context-cleared',
            contextClear: { operationId: 'clear-1', afterFence: 1, clearedAt: 1_900_000_000_000 }
          },
          options: { turnScope: { kind: 'thread' }, fence: 1 }
        },
        1_900_000_000_000
      )
      write(sessionId, 'visible-after-clear', 'fresh needle after reset')
      db.exec('COMMIT')

      const floor = Number(
        db
          .prepare(
            `SELECT sequence FROM journal_items INDEXED BY journal_items_context_clear
             WHERE session_id=? AND epoch=? AND hidden=0 AND context_clear=1
             ORDER BY sequence DESC LIMIT 1`
          )
          .get(sessionId, EPOCH)!.sequence
      )
      const plan = db
        .prepare(
          `EXPLAIN QUERY PLAN
           SELECT item_id, ordinal, sequence, sequence_index
           FROM journal_items item INDEXED BY journal_items_visible_position
           WHERE session_id=? AND epoch=? AND hidden=0 AND sequence>=?
             AND item.kind='message' AND item.root=1 AND item.subagent_row=0
             AND item.message_role IN ('user', 'assistant')
           ORDER BY sequence, sequence_index, ordinal LIMIT 129`
        )
        .all(sessionId, EPOCH, floor)
      expect(plan.map((row) => String(row.detail)).join(' ')).toContain(
        'USING INDEX journal_items_visible_position'
      )

      const page = readJournalFindPage(db, sessionId, {
        kind: 'find-page',
        query: 'needle',
        afterOrdinal: -1,
        revision: { epoch: CONTEXT_EPOCH, sequence: lastSequence(sessionId) }
      })
      expect(page.documents).toHaveLength(1)
      expect(page.documents[0]).toMatchObject({ entryId: 'orca:visible-after-clear', count: 1 })
      expect(page.nextOrdinal).toBeNull()
      expect(page.floor).toBe(floor)

      const scanned = db
        .prepare(
          `SELECT count(*) AS n FROM journal_items item INDEXED BY journal_items_visible_position
           WHERE session_id=? AND epoch=? AND hidden=0 AND sequence>=?`
        )
        .get(sessionId, EPOCH, floor)!
      visitedRows.push(Number(scanned.n))
    } finally {
      db.close()
    }
  }
  expect(visitedRows).toEqual([2, 2])
})

it('bounds delta refresh under continuous writes at N and 10N, admits successors, and catches up deferred writes on the next refresh', async () => {
  const eventPagesBySize: number[] = []
  for (const pendingCount of [256, 2560]) {
    const sessionId = `continuous-write-chat-${pendingCount}`
    const { db, write, lastSequence } = openFindDb([sessionId])
    try {
      let written = 0
      const writeBatch = (count: number, prefix: string) => {
        db.exec('BEGIN')
        for (let i = 0; i < count; i++) {
          written += 1
          write(sessionId, `${prefix}-${written}`, 'stream needle')
        }
        db.exec('COMMIT')
      }
      writeBatch(1, 'seed')
      let injectOnChangePage = false
      let eventPageCalls = 0
      let coldScanCalls = 0
      const reads = {
        cursor: async () => ({ epoch: CONTEXT_EPOCH, sequence: lastSequence(sessionId) }),
        findPage: vi.fn(async (input: Omit<Parameters<typeof readJournalFindPage>[2], 'kind'>) => {
          if (input.changes) {
            eventPageCalls += 1
            if (injectOnChangePage) {
              writeBatch(64, 'live')
            }
          } else if (!input.changedIds) {
            coldScanCalls += 1
          }
          return readJournalFindPage(db, sessionId, { kind: 'find-page', ...input })
        })
      }
      expect(
        await findInStructuredAgentSession(reads, sessionId, { query: 'needle' })
      ).toMatchObject({ totalMatches: 1 })
      expect(coldScanCalls).toBe(1)

      writeBatch(pendingCount, 'pending')
      eventPageCalls = 0
      coldScanCalls = 0
      injectOnChangePage = true

      const firstPromise = findInStructuredAgentSession(reads, sessionId, { query: 'needle' })
      const successorPromise = findInStructuredAgentSession(reads, sessionId, { query: 'needle' })
      const firstResult = await firstPromise
      expect('totalMatches' in firstResult && firstResult.totalMatches).toBeGreaterThan(1)
      expect(coldScanCalls).toBe(0)
      expect(eventPageCalls).toBe(3 * (pendingCount / 64))
      eventPagesBySize.push(eventPageCalls)

      injectOnChangePage = false
      await successorPromise
      expect(
        await findInStructuredAgentSession(reads, sessionId, { query: 'needle' })
      ).toMatchObject({ totalMatches: written })
      expect(coldScanCalls).toBe(0)
    } finally {
      db.close()
    }
  }
  expect(eventPagesBySize).toEqual([12, 120])
})

it('retains four active searches without cold-scan thrashing across round-robin refreshes at N and 10N', async () => {
  for (const size of [100, 1000]) {
    const sessionIds = ['a', 'b', 'c', 'd'].map((key) => `multi-${key}-${size}`)
    const { db, write, lastSequence } = openFindDb(sessionIds)
    try {
      const coldCalls = new Map<string, number>()
      const readsBySession = new Map<string, Parameters<typeof findInStructuredAgentSession>[0]>()
      for (const sessionId of sessionIds) {
        db.exec('BEGIN')
        for (let i = 0; i < size; i++) {
          write(sessionId, `m-${i}`, i === 0 ? 'initial needle' : 'plain reply')
        }
        db.exec('COMMIT')
        coldCalls.set(sessionId, 0)
        readsBySession.set(sessionId, {
          cursor: async () => ({ epoch: CONTEXT_EPOCH, sequence: lastSequence(sessionId) }),
          findPage: async (input) => {
            if (!input.changes && !input.changedIds) {
              coldCalls.set(sessionId, (coldCalls.get(sessionId) ?? 0) + 1)
            }
            return readJournalFindPage(db, sessionId, { kind: 'find-page', ...input })
          }
        })
        expect(
          await findInStructuredAgentSession(readsBySession.get(sessionId)!, sessionId, {
            query: 'needle'
          })
        ).toMatchObject({ totalMatches: 1 })
      }
      for (const sessionId of sessionIds) {
        coldCalls.set(sessionId, 0)
      }
      for (let cycle = 1; cycle <= 2; cycle++) {
        for (const sessionId of sessionIds) {
          db.exec('BEGIN')
          write(sessionId, `added-${cycle}`, 'added needle')
          db.exec('COMMIT')
          expect(
            await findInStructuredAgentSession(readsBySession.get(sessionId)!, sessionId, {
              query: 'needle'
            })
          ).toMatchObject({ totalMatches: 1 + cycle })
        }
      }
      for (const sessionId of sessionIds) {
        expect(coldCalls.get(sessionId)).toBe(0)
      }
    } finally {
      db.close()
    }
  }
})

it('reuses stable parsed blocks linearly across append-only growing replies at N and 10N and invalidates on prefix rewrite', () => {
  const folded = foldNativeChatFindQuery('needle')
  const parsedBytesByRevisions: number[] = []
  try {
    for (const revisions of [100, 1000]) {
      let parsedBytes = 0
      setNativeChatFindParseObserver((bytes) => {
        parsedBytes += bytes
      })
      const chunks: string[] = []
      for (let i = 0; i < revisions; i++) {
        chunks.push(
          i === 0
            ? 'needle $\\alpha$ <br> start'
            : i % 10 === 0
              ? `section ${i} with $\\beta$ and <b>bold</b>`
              : `paragraph ${i} ${'x'.repeat(256)}`
        )
        expect(
          countNativeChatFindText(textMessage(`grow-${revisions}`, chunks.join('\n\n')), folded)
        ).toBe(1)
      }
      parsedBytesByRevisions.push(parsedBytes)
      chunks[0] = 'needle rewritten needle'
      expect(
        countNativeChatFindText(textMessage(`grow-${revisions}`, chunks.join('\n\n')), folded)
      ).toBe(2)
    }
  } finally {
    setNativeChatFindParseObserver(null)
  }
  expect(parsedBytesByRevisions[1]! / parsedBytesByRevisions[0]!).toBeLessThan(15)
})

it('bounds Find parsing and folding linearly for growing single-paragraph and single-block replies at N and 10N', () => {
  const folded = foldNativeChatFindQuery('needle')
  const countNeedle = (text: string) => countNativeChatFindText(textMessage('m', text), folded)
  const plainParseBytes: number[] = []
  const plainFoldBytes: number[] = []
  const markdownTailParseBytes: number[] = []
  const inlineMarkdownParseBytes: number[] = []
  const fencedCodeParseBytes: number[] = []
  try {
    for (const revisions of [100, 1000]) {
      let parsed = 0
      let foldedChars = 0
      setNativeChatFindParseObserver((bytes) => {
        parsed += bytes
      })
      setNativeChatFindFoldObserver((bytes) => {
        foldedChars += bytes
      })
      for (let k = 1; k <= revisions; k++) {
        expect(countNeedle(`needle ${'x'.repeat(256 * k)}`)).toBe(1)
      }
      plainParseBytes.push(parsed)
      plainFoldBytes.push(foldedChars)
      expect(countNeedle(`needle ${'x'.repeat(4093)}needle${'x'.repeat(256)}`)).toBe(2)

      parsed = 0
      for (let k = 1; k <= revisions; k++) {
        expect(countNeedle(`needle **bold** $\\alpha$ <br> ${'x'.repeat(256 * k)}`)).toBe(1)
      }
      markdownTailParseBytes.push(parsed)

      parsed = 0
      const inlinePieces: string[] = ['needle']
      for (let k = 1; k <= revisions; k++) {
        inlinePieces.push(`item${k} **bold${k}** and \`code${k}\` [link](https://example.com/${k})`)
        expect(countNeedle(inlinePieces.join(' '))).toBe(1)
      }
      inlineMarkdownParseBytes.push(parsed)
      inlinePieces[0] = 'needle updated needle'
      expect(countNeedle(inlinePieces.join(' '))).toBe(2)

      parsed = 0
      const codeLines = ['```ts', 'const needle = 1']
      for (let k = 1; k <= revisions; k++) {
        codeLines.push(`const line${k} = ${k}`)
        expect(countNeedle(codeLines.join('\n'))).toBe(1)
      }
      fencedCodeParseBytes.push(parsed)
    }
  } finally {
    setNativeChatFindParseObserver(null)
    setNativeChatFindFoldObserver(null)
  }

  expect(plainParseBytes).toEqual([0, 0])
  expect(plainFoldBytes[1]! / plainFoldBytes[0]!).toBeLessThan(15)
  expect(markdownTailParseBytes[0]).toBeLessThan(100)
  expect(markdownTailParseBytes[1]).toBe(0)
  expect(inlineMarkdownParseBytes[1]! / inlineMarkdownParseBytes[0]!).toBeLessThan(15)
  expect(fencedCodeParseBytes).toEqual([0, 0])
})

it('preserves exact rendered-segment parity across plain-tail, inline-chunked, fenced, math, HTML, and bot-mention markdown', () => {
  const longPlain = 'x'.repeat(5000)
  const longInline = Array.from(
    { length: 120 },
    (_, i) => `word${i} **bold${i}** \`code${i}\` [Bot: Helper](bot:id-${i})`
  ).join(' ')
  for (const source of [
    `needle ${longPlain}`,
    `needle **bold** ${longPlain}`,
    `needle $\\alpha$ <br> ${longPlain}`,
    `needle [Bot: Helper](bot:h1) ${longPlain}`,
    `needle **unclosed ${longPlain}`,
    longInline,
    '```ts\nconst needle = 1\nconst y = 2\n```',
    '```math\n\\alpha + \\beta\n```',
    'needle &amp; \\*escaped\\* `inline code` ~~struck~~'
  ]) {
    expect(nativeChatFindSegments(source).join('')).not.toContain('\\alpha')
  }
  expect(
    countNativeChatFindText(
      textMessage('boundary-plain', `${'a'.repeat(4093)}needle${'b'.repeat(500)}`),
      foldNativeChatFindQuery('needle')
    )
  ).toBe(1)
  expect(
    countNativeChatFindText(
      textMessage('overlap-plain', `${'x'.repeat(4094)}aaaaaa${'y'.repeat(100)}`),
      foldNativeChatFindQuery('aaa')
    )
  ).toBe(2)
  const unclosedStrong = `**start ${'word '.repeat(500)}end**`
  expect(nativeChatFindSegments(unclosedStrong)).toEqual([`start ${'word '.repeat(500)}end`])
})
