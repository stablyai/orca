import type * as Zlib from 'node:zlib'
import { afterEach, expect, it, vi } from 'vitest'
import Database from '../../../sqlite/sync-database'
import type { AgentJournalRenderItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { migrateJournalDomainSchema } from '../database/journal-domain-schema'
import { writeJournalDomainCurrentItem } from '../items/journal-domain-current-item'
import { runJournalTransaction } from '../database/journal-database'
import { readOperationWindowItems } from '../operation-window/journal-operation-window-rows'
import { readJournalStoredItem } from '../items/journal-stored-output-rows'
import { readJournalSqlProjection } from '../sql-reader/journal-sql-read-transaction'
import { measureJournalReaderReply } from '../sql-reader/journal-sql-reader-reply-limit'
import { JournalSqlBatch } from '../sql-writer/journal-sql-batch'

const decodes = vi.hoisted(() => ({ count: 0 }))
vi.mock('node:zlib', async (load) => {
  const actual = await load<typeof Zlib>()
  return {
    ...actual,
    zstdDecompressSync: (...args: Parameters<typeof actual.zstdDecompressSync>) => {
      decodes.count++
      return actual.zstdDecompressSync(...args)
    }
  }
})

const target = { sessionId: 'chat', epoch: 'epoch' }
const prefix = [target.sessionId, target.epoch] as const
const OUTPUT = 'line of tool output\n'.repeat(2_000)
const databases: Database.Database[] = []
afterEach(() => {
  for (const db of databases.splice(0)) {
    db.close()
  }
})

function chat(): Database.Database {
  const db = new Database(':memory:')
  databases.push(db)
  migrateJournalDomainSchema(db)
  db.prepare(`INSERT INTO journal_chat_state(session_id,workspace_id,epoch,last_sequence,highest_fence)
    VALUES('chat','workspace','epoch',10,1)`).run()
  const item: AgentJournalRenderItem = {
    itemId: 'tool',
    revision: 1,
    sequence: 10,
    observedAt: 1,
    body: {
      kind: 'tool-call',
      name: 'shell',
      callId: 'tool',
      input: { command: 'cat big.log' },
      state: 'completed',
      output: { head: OUTPUT, byteLength: OUTPUT.length, digest: 'd', truncated: false }
    }
  }
  runJournalTransaction(db, () =>
    writeJournalDomainCurrentItem(db, target, { item, hidden: false, ownerFence: 1 })
  )
  return db
}

it('restores what a read sends inside its snapshot, so the reply is measured at full size', () => {
  const db = chat()
  decodes.count = 0
  const items = readJournalSqlProjection(db, target.sessionId, (scope) =>
    readOperationWindowItems(scope, 0, {})
  )
  expect(decodes.count).toBe(1)
  const tool = items.find((item) => item.itemId === 'tool')!
  expect(Object.getOwnPropertyDescriptor(tool.body, 'output')?.get).toBeUndefined()
  expect(measureJournalReaderReply({ type: 'point', id: 1, result: items }).bytes).toBeGreaterThan(
    OUTPUT.length
  )
})

it('restores a write batch result in its own command, before a later write changes the row', async () => {
  const db = chat()
  const row = db.prepare(`SELECT payload_json FROM journal_items`).get()!
  const { outcomes } = await new JournalSqlBatch(db).run(['read', 'rewrite'], (command) => {
    if (command === 'read') {
      return readJournalStoredItem(db, prefix, row.payload_json)
    }
    db.prepare(`UPDATE journal_items SET revision=revision+1`).run()
    return null
  })
  const read = outcomes[0]!.committed ? outcomes[0]!.value : null
  expect(Object.getOwnPropertyDescriptor(read!.body, 'output')?.get).toBeUndefined()
  expect(read!.body).toMatchObject({ output: { head: OUTPUT, truncated: false } })
})
