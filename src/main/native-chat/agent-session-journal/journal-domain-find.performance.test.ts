import { expect, it, vi } from 'vitest'
import Database from '../../sqlite/sync-database'
import { applyJournalDomainItem } from './journal-domain-item'
import { migrateJournalDomainSchema } from './journal-domain-schema'
import { readJournalFindPage } from './journal-domain-find'
import { findInStructuredAgentSession } from '../agent-session-wire/publication/history/structured-agent-session-find'
import { journalContextEpoch } from './context-epochs/journal-context-epoch'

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
