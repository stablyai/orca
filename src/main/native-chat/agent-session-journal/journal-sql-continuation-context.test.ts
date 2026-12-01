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

it('reads submission metadata before spending the reply byte budget on items', () => {
  const db = new Database(':memory:')
  try {
    migrateJournalDomainSchema(db)
    db.prepare(`INSERT INTO journal_chat_state(session_id,workspace_id,epoch,last_sequence,highest_fence)
      VALUES('chat','workspace','epoch',2,1)`).run()
    const bigOld: AgentJournalRenderItem = {
      itemId: 'old-item',
      revision: 1,
      sequence: 1,
      observedAt: 1,
      body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'x'.repeat(8_000) }] }
    }
    const rejected: AgentJournalRenderItem = {
      itemId: 'submission:m-rejected',
      revision: 1,
      sequence: 2,
      observedAt: 2,
      body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'do not deliver' }] }
    }
    runJournalTransaction(db, () => {
      writeJournalDomainCurrentItem(db, target, { item: bigOld, hidden: false, ownerFence: 1 })
      writeJournalDomainCurrentItem(db, target, { item: rejected, hidden: false, ownerFence: 1 })
      db.prepare(`INSERT INTO journal_submission_attempts(
        session_id,epoch,message_id,attempt_sequence,attempt_index,current,item_id,ordinal,
        submitted_at,accepted_sequence,fingerprint,dispatch_state,dispatch_fence,payload_json
      ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
        'chat',
        'epoch',
        'm-rejected',
        2,
        0,
        1,
        'submission:m-rejected',
        1,
        2,
        2,
        'fp',
        'rejected',
        1,
        JSON.stringify({
          clientMessageId: 'm-rejected',
          fence: 1,
          payloadFingerprint: 'fp',
          dispatchState: 'rejected',
          providerItemId: null,
          reason: 'cancelled',
          source: { kind: 'user' },
          submittedAt: 2,
          resolvedAt: 2
        })
      )
    })
    const result = readJournalDomainContinuation(db, target, {
      kind: 'continuation-context',
      boundary: { beforeFence: 2, excludeSubmission: 'current', maxReplyBytes: 4_000 }
    })
    expect(result.kind).toBe('continuation-context')
    if (result.kind === 'continuation-context') {
      expect(result.context.submissions.map((s) => [s.clientMessageId, s.dispatchState])).toEqual([
        ['m-rejected', 'rejected']
      ])
      expect(result.context.items.map((item) => item.itemId)).toEqual(['submission:m-rejected'])
    }
  } finally {
    db.close()
  }
})
