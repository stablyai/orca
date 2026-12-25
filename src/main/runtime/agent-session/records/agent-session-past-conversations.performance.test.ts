import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { agentSessionLeaseFixture } from '../../../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import { countIo, expectIoAtScale } from '../../../../shared/testing/operation-count.test-support'
import {
  initializeJournalDomainDatabase,
  openJournalDomainDatabase
} from '../../../native-chat/agent-session-journal/database/journal-domain-database'
import { applyJournalWriterStoreEffect } from '../../../native-chat/agent-session-journal/writing/journal-writer-store-effect'
import { claudePast, releasedChat } from './agent-session-past-conversations.test-fixture'
import { seedTestAgentSessionRecordStore } from './agent-session-record-store-persistence.test-fixture'

const pastIds = (count: number) =>
  claudePast(...Array.from({ length: count }, (_, i) => `past-${i}`))

// #77872 first kept the list in the record, so every lease renewal rewrote and resent all of it.
it('renews a chat with 1,000 past conversations by the SQL, bytes and rows of one with 100', async () => {
  const lease = agentSessionLeaseFixture({
    sessionId: 'chat-held',
    runtimeFence: 2,
    provenHandleLinkId: 'link-chat-held-0'
  })
  const childProbe = { outcome: 'identity-matched', matchedOn: ['held-child'] } as const
  const renewal = { sessionId: 'chat-held', fence: 2, childProbe, now: 40_000 }
  const sizes: unknown[] = []
  const io = countIo()
  try {
    await expectIoAtScale(
      async (count) => {
        const dir = mkdtempSync(join(tmpdir(), 'orca-past-renew-'))
        const held = { lease, pastConversations: pastIds(count) }
        const records = [releasedChat('chat-held', 'claude', ['c-1'], held)]
        await seedTestAgentSessionRecordStore(dir, { records })
        const { db } = openJournalDomainDatabase(await initializeJournalDomainDatabase(dir))
        io.spy('sql', db, 'prepare', 'exec')
        return { dir, db }
      },
      ({ db }) => {
        const command = { kind: 'renew', renewals: [renewal], leaseTtlMs: 9_000 } as const
        const mutation = { input: { kind: 'command', command } } as const
        const { writes, value } = applyJournalWriterStoreEffect(db, { kind: 'store', mutation })
        expect(writes.pastConversations).toEqual([])
        sizes.push(JSON.stringify({ writes, value }).length)
      },
      {
        n: 100,
        ceiling: { fs: 0, rpc: 0, sql: 3 },
        io,
        cleanup: ({ dir, db }) => {
          const sizeAndChanges =
            'SELECT length(record_json) AS n, total_changes() AS rows FROM agent_session_records'
          const saved = db.prepare(sizeAndChanges).get()
          expect(saved?.rows).toBe(1)
          sizes.push(saved?.n)
          db.close()
          rmSync(dir, { recursive: true, force: true })
        }
      }
    )
  } finally {
    io.restore()
  }
  expect(sizes.slice(2)).toEqual(sizes.slice(0, 2))
})
