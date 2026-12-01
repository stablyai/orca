import { afterEach, expect, it } from 'vitest'
import Database from '../../sqlite/sync-database'
import type { AgentJournalRenderItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { migrateJournalDomainSchema } from './journal-domain-schema'
import { writeJournalDomainCurrentItem } from './journal-domain-current-item'
import { runJournalTransaction } from './database/journal-database'
import { readJournalDomainContinuation } from './journal-sql-continuation-context'
import { setJournalStoredOutputWrites } from './journal-stored-output'

const target = { sessionId: 'chat', epoch: 'epoch' }
// Three UTF-8 bytes per character: the row passes 64 KiB in bytes, not in characters.
const INPUT = '漢'.repeat(18_000)
const OUTPUT = 'line of tool output\n'.repeat(2_000)

const tool: AgentJournalRenderItem = {
  itemId: 'tool',
  revision: 1,
  sequence: 10,
  observedAt: 1,
  body: {
    kind: 'tool-call',
    name: 'shell',
    callId: 'tool',
    input: { text: INPUT },
    state: 'completed',
    output: { head: OUTPUT, byteLength: OUTPUT.length, digest: 'd', truncated: false }
  }
}

function exportWith(writes: boolean) {
  setJournalStoredOutputWrites(writes)
  const db = new Database(':memory:')
  try {
    migrateJournalDomainSchema(db)
    db.prepare(`INSERT INTO journal_chat_state(session_id,workspace_id,epoch,last_sequence,highest_fence)
      VALUES('chat','workspace','epoch',10,1)`).run()
    runJournalTransaction(db, () =>
      writeJournalDomainCurrentItem(db, target, { item: tool, hidden: false, ownerFence: 1 })
    )
    const stored = db
      .prepare('SELECT octet_length(output_blob) IS NOT NULL AS stored FROM journal_items')
      .get()!.stored
    return {
      stored,
      read: readJournalDomainContinuation(db, target, { kind: 'continuation-context' })
    }
  } finally {
    db.close()
  }
}

afterEach(() => setJournalStoredOutputWrites(true))

it('cuts a compressed output in a hand-off export exactly as it cuts the same output inline', () => {
  const inline = exportWith(false)
  const compressed = exportWith(true)
  expect([inline.stored, compressed.stored]).toEqual([0, 1])
  expect(inline.read.kind === 'continuation-context' && inline.read.context.continued).toEqual([
    { index: 0, itemId: 'tool', revision: 1, field: 'output', bytes: OUTPUT.length }
  ])
  expect(compressed.read).toEqual(inline.read)
})
