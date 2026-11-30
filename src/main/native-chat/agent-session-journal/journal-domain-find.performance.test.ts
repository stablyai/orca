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

it('handles concurrent appends during delta refresh without falling back to a cold scan at N and 10N', async () => {
  for (const historySize of [200, 2000]) {
    const db = new Database(':memory:')
    const sessionId = `concurrent-chat-${historySize}`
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
      function commitWrite(id: string, text: string) {
        db.exec('BEGIN')
        write(id, text)
        db.exec('COMMIT')
      }
      db.exec('BEGIN')
      for (let i = 0; i < historySize; i++) {
        write(`hist-${i}`, i === 0 ? 'first needle' : 'plain history')
      }
      db.exec('COMMIT')

      let injectedBeforeChanges = false
      let injectedBeforeBodies = false
      const findPage = vi.fn(
        async (input: Omit<Parameters<typeof readJournalFindPage>[2], 'kind'>) => {
          if (input.changes && !injectedBeforeChanges) {
            injectedBeforeChanges = true
            commitWrite('concurrent-1', 'concurrent one needle')
          } else if (input.changedIds && !injectedBeforeBodies) {
            injectedBeforeBodies = true
            commitWrite('concurrent-2', 'concurrent two needle')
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
      ).toMatchObject({
        totalMatches: 1
      })
      findPage.mockClear()

      commitWrite('delta-0', 'delta zero needle')
      const result = await findInStructuredAgentSession(reads, sessionId, { query: 'needle' })
      expect(result).toMatchObject({ totalMatches: 4 })
      if ('navigation' in result) {
        expect(result.navigation.map((entry) => entry.entryId)).toEqual([
          'orca:hist-0',
          'orca:delta-0',
          'orca:concurrent-1',
          'orca:concurrent-2'
        ])
      }
      // Zero cold scans (neither changes nor changedIds) regardless of history size N vs 10N.
      const coldCalls = findPage.mock.calls.filter(([arg]) => !arg.changes && !arg.changedIds)
      expect(coldCalls).toHaveLength(0)
      const bodyCalls = findPage.mock.calls.filter(([arg]) => Array.isArray(arg.changedIds))
      const totalBodyIds = bodyCalls.reduce((sum, [arg]) => sum + arg.changedIds!.length, 0)
      expect(totalBodyIds).toBeLessThanOrEqual(4)
    } finally {
      db.close()
    }
  }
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
