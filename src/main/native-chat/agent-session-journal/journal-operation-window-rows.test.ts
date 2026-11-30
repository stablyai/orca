import { afterEach, expect, it } from 'vitest'
import Database from '../../sqlite/sync-database'
import type { AgentJournalRenderItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { migrateJournalDomainSchema } from './journal-domain-schema'
import { writeJournalDomainCurrentItem } from './journal-domain-current-item'
import { runJournalTransaction } from './database/journal-database'
import { JournalSqlScope } from './journal-sql-scope'
import { readOperationWindowItems } from './journal-operation-window-rows'

const target = { sessionId: 'chat', epoch: 'epoch' }
const OUTPUT = 'line of tool output\n'.repeat(2_000)
const databases: Database.Database[] = []
afterEach(() => {
  for (const db of databases.splice(0)) {
    db.close()
  }
})

function chatWithStoredOutput(): Database.Database {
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
      input: {},
      state: 'completed',
      output: { head: OUTPUT, byteLength: OUTPUT.length, digest: 'd', truncated: false }
    }
  }
  runJournalTransaction(db, () =>
    writeJournalDomainCurrentItem(db, target, { item, hidden: false, ownerFence: 1 })
  )
  return db
}

const output = (items: AgentJournalRenderItem[]) => {
  const body = items.find((item) => item.itemId === 'tool')?.body
  return body?.kind === 'tool-call' ? body.output : undefined
}

it('restores no compressed output for a window read without tool output', () => {
  const db = chatWithStoredOutput()
  expect(
    db.prepare('SELECT octet_length(output_blob) IS NOT NULL AS stored FROM journal_items').get()!
      .stored
  ).toBe(1)
  const scope = new JournalSqlScope(db, target.sessionId, target.epoch)
  const without = output(readOperationWindowItems(scope, 0, { withoutToolOutput: true }))
  expect(without).toMatchObject({ head: '', truncated: true, byteLength: OUTPUT.length })
  expect(without && 'stored' in without).toBe(false)
  expect(scope.work.decodedBytes).toBeLessThan(OUTPUT.length / 10)
  expect(output(readOperationWindowItems(scope, 0, {}))?.head).toBe(OUTPUT)
})
