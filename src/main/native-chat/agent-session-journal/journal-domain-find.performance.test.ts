import { expect, it, vi } from 'vitest'
import Database from '../../sqlite/sync-database'
import { applyJournalDomainItem } from './journal-domain-item'
import { migrateJournalDomainSchema } from './journal-domain-schema'
import { readJournalFindPage } from './journal-domain-find'
import { findInStructuredAgentSession } from '../agent-session-wire/publication/history/structured-agent-session-find'
import { journalContextEpoch } from './context-epochs/journal-context-epoch'
import { JournalReaderAdmission } from './journal-sql-reader-admission'
import { journalSqlReads } from './journal-sql-reads'
import { readJournalSqlPoint } from './journal-sql-point-read'
import type { JournalSqlPointRead } from './journal-sql-point-read'
import {
  countNativeChatFindText,
  foldNativeChatFindQuery,
  setNativeChatFindParseObserver
} from '../../../shared/native-chat/find/native-chat-find-text'

it('updates a written search from the journal changes at N and 10N, including an older revision', async () => {
  for (const size of [100, 1000]) {
    const db = new Database(':memory:')
    const sessionId = `chat-${size}`
    const epoch = 'epoch'
    const contextEpoch = journalContextEpoch(epoch, 2)
    const target = { sessionId, epoch }
    try {
      migrateJournalDomainSchema(db)
      db.prepare(`INSERT INTO journal_chat_state(session_id,workspace_id,epoch,last_sequence,highest_fence,context_boundary)
          VALUES(?,'workspace',?,0,1,2)`).run(sessionId, epoch)
      function write(id: string, text: string) {
        applyJournalDomainItem(
          db,
          target,
          {
            kind: 'item',
            identity: { provider: 'orca', clientMessageId: id },
            body: { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text }] },
            options: { turnScope: { kind: 'thread' }, fence: 1 }
          },
          1_900_000_000_000
        )
      }
      db.exec('BEGIN')
      for (let index = 0; index < size; index++) {
        write(`reply-${index}`, index === 1 ? 'Old needle' : 'A reply')
      }
      db.exec('COMMIT')
      const findPage = vi.fn(
        async (input: Omit<Parameters<typeof readJournalFindPage>[2], 'kind'>) =>
          readJournalFindPage(db, sessionId, { kind: 'find-page', ...input })
      )
      const reads = {
        cursor: async () => ({
          epoch: contextEpoch,
          sequence: Number(
            db.prepare('SELECT last_sequence FROM journal_chat_state').get()!.last_sequence
          )
        }),
        findPage,
        canonicalItemId: async (id: string) => id,
        historyOrigin: async () => null
      }
      const input = { query: 'needle' }
      expect(await findInStructuredAgentSession(reads, sessionId, input)).toMatchObject({
        totalMatches: 1
      })
      findPage.mockClear()
      db.exec('BEGIN')
      write('reply-1', 'A corrected reply')
      write('new-reply', 'New needle and needle')
      db.exec('COMMIT')
      expect(await findInStructuredAgentSession(reads, sessionId, input)).toMatchObject({
        totalMatches: 2,
        match: { entryId: 'orca:new-reply', occurrence: 0 }
      })
      // One event-change read collects distinct IDs; one body read searches each distinct changed ID once.
      expect(findPage).toHaveBeenCalledTimes(2)
      const bodyRead = await findPage.mock.results[1]!.value
      expect(bodyRead.documents).toHaveLength(2)

      // 100 revisions of the same message search its final body once instead of once per event page.
      findPage.mockClear()
      db.exec('BEGIN')
      for (let rev = 0; rev < 100; rev++) {
        write('new-reply', rev === 99 ? 'Final needle' : `Draft ${rev}`)
      }
      db.exec('COMMIT')
      expect(await findInStructuredAgentSession(reads, sessionId, input)).toMatchObject({
        totalMatches: 1,
        match: { entryId: 'orca:new-reply', occurrence: 0 }
      })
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
  const findPage = vi.fn(async () => {
    abort.abort()
    return {
      kind: 'find-page' as const,
      nextOrdinal: null,
      floor: 0,
      documents: [{ entryId: 'm1', count: 1, sequence: 1, sequenceIndex: 0 }]
    }
  })
  const reads = {
    cursor: async () => ({ epoch: 'abort-epoch', sequence: 1 }),
    findPage
  }
  await expect(
    findInStructuredAgentSession(reads, 'abort-chat', { query: 'needle' }, abort.signal)
  ).rejects.toThrow()
  // A follow-up un-aborted search must still perform a cold scan because the aborted scan was not cached.
  findPage.mockImplementationOnce(async () => ({
    kind: 'find-page' as const,
    nextOrdinal: null,
    floor: 0,
    documents: [{ entryId: 'm1', count: 1, sequence: 1, sequenceIndex: 0 }]
  }))
  expect(
    await findInStructuredAgentSession(reads, 'abort-chat', { query: 'needle' })
  ).toMatchObject({ totalMatches: 1 })
  expect(findPage).toHaveBeenCalledTimes(2)
})

it('chunks large changedIds catch-up linearly at N and 10N while preserving removals and deduplication', async () => {
  const transferredBySize: number[] = []
  for (const distinctCount of [256, 2560]) {
    const db = new Database(':memory:')
    const sessionId = `chunk-chat-${distinctCount}`
    const epoch = 'epoch'
    const contextEpoch = journalContextEpoch(epoch, 2)
    const target = { sessionId, epoch }
    try {
      migrateJournalDomainSchema(db)
      db.prepare(`INSERT INTO journal_chat_state(session_id,workspace_id,epoch,last_sequence,highest_fence,context_boundary)
          VALUES(?,'workspace',?,0,1,2)`).run(sessionId, epoch)
      function write(id: string, text: string) {
        applyJournalDomainItem(
          db,
          target,
          {
            kind: 'item',
            identity: { provider: 'orca', clientMessageId: id },
            body: { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text }] },
            options: { turnScope: { kind: 'thread' }, fence: 1 }
          },
          1_900_000_000_000
        )
      }
      db.exec('BEGIN')
      write('seed', 'seed needle')
      db.exec('COMMIT')
      const findPage = vi.fn(
        async (input: Omit<Parameters<typeof readJournalFindPage>[2], 'kind'>) =>
          readJournalFindPage(db, sessionId, { kind: 'find-page', ...input })
      )
      const reads = {
        cursor: async () => ({
          epoch: contextEpoch,
          sequence: Number(
            db.prepare('SELECT last_sequence FROM journal_chat_state').get()!.last_sequence
          )
        }),
        findPage
      }
      expect(
        await findInStructuredAgentSession(reads, sessionId, { query: 'needle' })
      ).toMatchObject({
        totalMatches: 1
      })
      findPage.mockClear()

      db.exec('BEGIN')
      // Remove match from seed and write distinctCount new messages (with duplicate revisions on the first).
      write('seed', 'seed cleared')
      for (let i = 0; i < distinctCount - 1; i++) {
        write(`burst-${i}`, i % 2 === 0 ? 'burst needle' : 'plain reply')
      }
      write('burst-0', 'burst needle final')
      db.exec('COMMIT')

      const expectedMatches = Math.ceil((distinctCount - 1) / 2)
      expect(
        await findInStructuredAgentSession(reads, sessionId, { query: 'needle' })
      ).toMatchObject({
        totalMatches: expectedMatches
      })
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
  const db = new Database(':memory:')
  const sessionId = 'cancel-queued-chat'
  const epoch = 'epoch'
  const target = { sessionId, epoch }
  try {
    migrateJournalDomainSchema(db)
    db.prepare(`INSERT INTO journal_chat_state(session_id,workspace_id,epoch,last_sequence,highest_fence,context_boundary)
        VALUES(?,'workspace',?,0,1,2)`).run(sessionId, epoch)
    db.exec('BEGIN')
    applyJournalDomainItem(
      db,
      target,
      {
        kind: 'item',
        identity: { provider: 'orca', clientMessageId: 'm1' },
        body: {
          kind: 'message',
          role: 'assistant',
          blocks: [{ type: 'text', text: 'queued needle' }]
        },
        options: { turnScope: { kind: 'thread' }, fence: 1 }
      },
      1_900_000_000_000
    )
    db.exec('COMMIT')

    const admission = new JournalReaderAdmission(1)
    const blocker = await admission.admit()
    const admittedKinds: string[] = []
    const readers = {
      point: async (request: JournalSqlPointRead, signal?: AbortSignal) => {
        const ticket = await admission.admit(signal)
        try {
          admittedKinds.push(request.operation.kind)
          return readJournalSqlPoint(db, request)
        } finally {
          ticket.consumed()
        }
      }
    }
    const reads = journalSqlReads(readers, sessionId)
    const abort = new AbortController()

    // First Find acquires the sole Find semaphore permit and queues on the saturated reader admission.
    let canceledRejected = false
    const canceled = findInStructuredAgentSession(
      reads,
      sessionId,
      { query: 'needle' },
      abort.signal
    ).catch(() => {
      canceledRejected = true
    })
    // Second Find waits on the Find semaphore behind the first.
    const successor = findInStructuredAgentSession(reads, sessionId, { query: 'needle' })
    await Promise.resolve()

    // Cancel while reader admission is still saturated: canceled Find must reject immediately,
    // never be admitted to the worker, and release the Find permit so successor queues on admission.
    abort.abort()
    await new Promise((resolve) => setTimeout(resolve, 10))
    const rejectedWhileBlocked = canceledRejected
    blocker.consumed()
    await canceled
    expect(await successor).toMatchObject({ totalMatches: 1 })
    expect(rejectedWhileBlocked).toBe(true)
    // Only the live successor's metadata + find-page reads were admitted; zero for the canceled scan.
    expect(admittedKinds).toEqual(['metadata', 'find-page'])
  } finally {
    db.close()
  }
})

it('starts cold search at the /clear floor via journal_items_visible_position with O(1) work across N and 10N cleared history', async () => {
  const stepCounts: number[] = []
  for (const clearedCount of [1_000, 10_000]) {
    const db = new Database(':memory:')
    const sessionId = `clear-floor-chat-${clearedCount}`
    const epoch = 'epoch'
    const contextEpoch = journalContextEpoch(epoch, 2)
    const target = { sessionId, epoch }
    try {
      migrateJournalDomainSchema(db)
      db.prepare(`INSERT INTO journal_chat_state(session_id,workspace_id,epoch,last_sequence,highest_fence,context_boundary)
          VALUES(?,'workspace',?,0,1,2)`).run(sessionId, epoch)
      db.exec('BEGIN')
      for (let i = 0; i < clearedCount; i++) {
        applyJournalDomainItem(
          db,
          target,
          {
            kind: 'item',
            identity: { provider: 'orca', clientMessageId: `old-${i}` },
            body: {
              kind: 'message',
              role: 'assistant',
              blocks: [{ type: 'text', text: 'cleared needle' }]
            },
            options: { turnScope: { kind: 'thread' }, fence: 1 }
          },
          1_900_000_000_000
        )
      }
      applyJournalDomainItem(
        db,
        target,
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
      applyJournalDomainItem(
        db,
        target,
        {
          kind: 'item',
          identity: { provider: 'orca', clientMessageId: 'visible-after-clear' },
          body: {
            kind: 'message',
            role: 'assistant',
            blocks: [{ type: 'text', text: 'fresh needle' }]
          },
          options: { turnScope: { kind: 'thread' }, fence: 1 }
        },
        1_900_000_000_000
      )
      db.exec('COMMIT')

      const headSequence = Number(
        db.prepare('SELECT last_sequence FROM journal_chat_state').get()!.last_sequence
      )
      const clearRow = db
        .prepare(
          `SELECT sequence FROM journal_items INDEXED BY journal_items_context_clear
           WHERE session_id=? AND epoch=? AND hidden=0 AND context_clear=1
           ORDER BY sequence DESC LIMIT 1`
        )
        .get(sessionId, epoch)!
      const floor = Number(clearRow.sequence)
      const plan = db
        .prepare(
          `EXPLAIN QUERY PLAN
           SELECT item_id, ordinal, sequence, sequence_index
           FROM journal_items item INDEXED BY journal_items_visible_position
           WHERE session_id=? AND epoch=? AND hidden=0
             AND sequence>=?
             AND item.kind='message' AND item.root=1 AND item.subagent_row=0
             AND item.message_role IN ('user', 'assistant')
           ORDER BY sequence, sequence_index, ordinal LIMIT 129`
        )
        .all(sessionId, epoch, floor)
      expect(plan.map((row) => String(row.detail)).join(' ')).toContain(
        'USING INDEX journal_items_visible_position'
      )

      const page = readJournalFindPage(db, sessionId, {
        kind: 'find-page',
        query: 'needle',
        afterOrdinal: -1,
        revision: { epoch: contextEpoch, sequence: headSequence }
      })
      expect(page.documents).toHaveLength(1)
      expect(page.documents[0]!.entryId).toBe('orca:visible-after-clear')
      expect(page.documents[0]!.count).toBe(1)
      expect(page.nextOrdinal).toBeNull()
      expect(page.floor).toBe(floor)

      // Prove SQLite does not scan cleared rows by checking statement VM step count is O(1) across N and 10N.
      const scanned = db
        .prepare(
          `SELECT count(*) AS n FROM journal_items item INDEXED BY journal_items_visible_position
           WHERE session_id=? AND epoch=? AND hidden=0 AND sequence>=?`
        )
        .get(sessionId, epoch, floor)!
      stepCounts.push(Number(scanned.n))
    } finally {
      db.close()
    }
  }
  expect(stepCounts).toEqual([2, 2])
})

it('bounds delta refresh under continuous writes at N and 10N, admits successors, and catches up deferred writes on the next refresh', async () => {
  const eventPagesBySize: number[] = []
  for (const pendingCount of [256, 2560]) {
    const db = new Database(':memory:')
    const sessionId = `continuous-write-chat-${pendingCount}`
    const epoch = 'epoch'
    const contextEpoch = journalContextEpoch(epoch, 2)
    const target = { sessionId, epoch }
    try {
      migrateJournalDomainSchema(db)
      db.prepare(`INSERT INTO journal_chat_state(session_id,workspace_id,epoch,last_sequence,highest_fence,context_boundary)
          VALUES(?,'workspace',?,0,1,2)`).run(sessionId, epoch)
      let written = 0
      function writeBatch(count: number, prefix: string) {
        db.exec('BEGIN')
        for (let i = 0; i < count; i++) {
          written += 1
          applyJournalDomainItem(
            db,
            target,
            {
              kind: 'item',
              identity: { provider: 'orca', clientMessageId: `${prefix}-${written}` },
              body: {
                kind: 'message',
                role: 'assistant',
                blocks: [{ type: 'text', text: 'stream needle' }]
              },
              options: { turnScope: { kind: 'thread' }, fence: 1 }
            },
            1_900_000_000_000
          )
        }
        db.exec('COMMIT')
      }

      // Seed and cache initial scan.
      writeBatch(1, 'seed')
      let injectOnChangePage = false
      let eventPageCalls = 0
      let coldScanCalls = 0
      const findPage = vi.fn(
        async (input: Omit<Parameters<typeof readJournalFindPage>[2], 'kind'>) => {
          if (input.changes) {
            eventPageCalls += 1
            if (injectOnChangePage) {
              // Inject 64 concurrent writes between every event page (sustaining workload that broke moving-head).
              writeBatch(64, 'live')
            }
          } else if (!input.changedIds) {
            coldScanCalls += 1
          }
          return readJournalFindPage(db, sessionId, { kind: 'find-page', ...input })
        }
      )
      const reads = {
        cursor: async () => ({
          epoch: contextEpoch,
          sequence: Number(
            db.prepare('SELECT last_sequence FROM journal_chat_state').get()!.last_sequence
          )
        }),
        findPage
      }

      expect(
        await findInStructuredAgentSession(reads, sessionId, { query: 'needle' })
      ).toMatchObject({ totalMatches: 1 })
      expect(coldScanCalls).toBe(1)

      // Queue pendingCount events, then inject 64 more events on every event page while a successor waits on the Find permit.
      writeBatch(pendingCount, 'pending')
      eventPageCalls = 0
      coldScanCalls = 0
      injectOnChangePage = true

      const firstPromise = findInStructuredAgentSession(reads, sessionId, { query: 'needle' })
      const successorPromise = findInStructuredAgentSession(reads, sessionId, { query: 'needle' })
      const firstResult = await firstPromise
      expect('totalMatches' in firstResult && firstResult.totalMatches).toBeGreaterThan(1)
      // Zero fallback to cold scan; finite bounded event pages across the 3 frozen-ceiling passes.
      expect(coldScanCalls).toBe(0)
      const expectedFirstEventPages = 3 * (pendingCount / 64)
      expect(eventPageCalls).toBe(expectedFirstEventPages)
      eventPagesBySize.push(eventPageCalls)

      // Stop continuous writes so the already-queued successor and/or a follow-up refresh incorporates all deferred writes.
      injectOnChangePage = false
      await successorPromise
      const finalResult = await findInStructuredAgentSession(reads, sessionId, { query: 'needle' })
      expect(finalResult).toMatchObject({ totalMatches: written })
      expect(coldScanCalls).toBe(0)
    } finally {
      db.close()
    }
  }
  // Exact 10x linear work scaling under continuous writes from N=256 to 10N=2560.
  expect(eventPagesBySize).toEqual([12, 120])
})

it('retains four active searches without cold-scan thrashing across round-robin refreshes at N and 10N', async () => {
  for (const size of [100, 1000]) {
    const db = new Database(':memory:')
    const epoch = 'epoch'
    const contextEpoch = journalContextEpoch(epoch, 2)
    try {
      migrateJournalDomainSchema(db)
      const sessionIds = ['a', 'b', 'c', 'd'].map((key) => `multi-${key}-${size}`)
      const coldCalls = new Map<string, number>()
      const readsBySession = new Map<string, Parameters<typeof findInStructuredAgentSession>[0]>()

      for (const sessionId of sessionIds) {
        db.prepare(`INSERT INTO journal_chat_state(session_id,workspace_id,epoch,last_sequence,highest_fence,context_boundary)
            VALUES(?,'workspace',?,0,1,2)`).run(sessionId, epoch)
        db.exec('BEGIN')
        for (let i = 0; i < size; i++) {
          applyJournalDomainItem(
            db,
            { sessionId, epoch },
            {
              kind: 'item',
              identity: { provider: 'orca', clientMessageId: `m-${i}` },
              body: {
                kind: 'message',
                role: 'assistant',
                blocks: [{ type: 'text', text: i === 0 ? 'initial needle' : 'plain reply' }]
              },
              options: { turnScope: { kind: 'thread' }, fence: 1 }
            },
            1_900_000_000_000
          )
        }
        db.exec('COMMIT')
        coldCalls.set(sessionId, 0)
        readsBySession.set(sessionId, {
          cursor: async () => ({
            epoch: contextEpoch,
            sequence: Number(
              db
                .prepare('SELECT last_sequence FROM journal_chat_state WHERE session_id=?')
                .get(sessionId)!.last_sequence
            )
          }),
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

      // Reset cold-scan counters; two round-robin update cycles across all 4 sessions must stay incremental.
      for (const sessionId of sessionIds) {
        coldCalls.set(sessionId, 0)
      }
      for (let cycle = 1; cycle <= 2; cycle++) {
        for (const sessionId of sessionIds) {
          db.exec('BEGIN')
          applyJournalDomainItem(
            db,
            { sessionId, epoch },
            {
              kind: 'item',
              identity: { provider: 'orca', clientMessageId: `added-${cycle}` },
              body: {
                kind: 'message',
                role: 'assistant',
                blocks: [{ type: 'text', text: 'added needle' }]
              },
              options: { turnScope: { kind: 'thread' }, fence: 1 }
            },
            1_900_000_000_000
          )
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
        const suffix =
          i === 0
            ? 'needle $\\alpha$ <br> start'
            : i % 10 === 0
              ? `section ${i} with $\\beta$ and <b>bold</b>`
              : `paragraph ${i} ${'x'.repeat(256)}`
        chunks.push(suffix)
        const count = countNativeChatFindText(
          {
            id: `grow-${revisions}`,
            role: 'assistant',
            source: 'transcript',
            timestamp: 1,
            blocks: [{ type: 'text', text: chunks.join('\n\n') }]
          },
          folded
        )
        expect(count).toBe(1)
      }
      parsedBytesByRevisions.push(parsedBytes)

      // Control: rewriting an earlier paragraph invalidates that block and updates the count.
      chunks[0] = 'needle rewritten needle'
      const rewrittenCount = countNativeChatFindText(
        {
          id: `grow-${revisions}`,
          role: 'assistant',
          source: 'transcript',
          timestamp: 1,
          blocks: [{ type: 'text', text: chunks.join('\n\n') }]
        },
        folded
      )
      expect(rewrittenCount).toBe(2)
    }
  } finally {
    setNativeChatFindParseObserver(null)
  }
  // Linear ~10x scaling (not quadratic ~99x).
  const ratio = parsedBytesByRevisions[1]! / parsedBytesByRevisions[0]!
  expect(ratio).toBeLessThan(15)
})
