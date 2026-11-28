import { expect, it } from 'vitest'
import Database from '../../sqlite/sync-database'
import { SlackAnswerPresentationSchema } from '../../../shared/connectors/slack-answer-presentation'
import { migrateJournalDomainSchema } from './database/journal-domain-migrations'
import { runJournalTransaction } from './database/journal-database'
import { prepareSlackAnswerPresentation } from './connector-replies/journal-slack-answer-presentation'
import { readJournalDomainOperationWindow } from './journal-domain-operation-window'
import {
  JOURNAL_READER_REPLY_BYTE_LIMIT,
  limitJournalReaderReply
} from './journal-sql-reader-reply-limit'
import { JournalSqlScope } from './journal-sql-scope'

it('rejects an oversized anchored window before decoding its prepared answers', () => {
  const db = new Database(':memory:')
  try {
    migrateJournalDomainSchema(db)
    db.exec(`INSERT INTO journal_chat_state(session_id,workspace_id,epoch,last_sequence,highest_fence)
      VALUES('chat','worktree','epoch',768,1)`)
    const scope = new JournalSqlScope(db, 'chat', 'epoch')
    const presentation = SlackAnswerPresentationSchema.parse({
      v: 1,
      text: 'The tests passed. '.repeat(80).trim(),
      visual: {
        kind: 'table',
        title: 'Test runs',
        source: 'Build report',
        columns: [{ label: 'Suite' }],
        rows: [['Desktop']]
      }
    })
    const insert = db.prepare(`INSERT INTO journal_items
      (session_id,epoch,item_id,ordinal,revision,sequence,sequence_index,owner_fence,kind,turn_id,
        lifecycle_state,payload_json)
      VALUES('chat','epoch',?,?,1,?,0,1,?,?,?,?)`)
    const settled = db.prepare(`UPDATE journal_items SET lifecycle_state='completed', payload_json=?
      WHERE session_id='chat' AND epoch='epoch' AND item_id=?`)
    let itemBytes = 0
    runJournalTransaction(db, () => {
      for (let n = 1; n <= 256; n++) {
        const itemId = `turn-${n}`
        const body = { kind: 'turn', turnId: itemId, outcome: 'success', state: 'completed' }
        const row = { itemId, sequence: n, revision: 1, observedAt: n, body }
        insert.run(itemId, n, n, 'turn', itemId, 'running', JSON.stringify(row))
        expect(
          prepareSlackAnswerPresentation(
            db,
            { sessionId: 'chat', epoch: 'epoch', turnItemId: itemId },
            presentation,
            n
          )
        ).toBe(true)
        const saved = JSON.stringify(row)
        settled.run(saved, itemId)
        itemBytes += Buffer.byteLength(saved)
      }
      const text = 'x'.repeat(
        Math.floor((JOURNAL_READER_REPLY_BYTE_LIMIT - itemBytes - 140_000) / 512)
      )
      for (let n = 257; n <= 768; n++) {
        const itemId = `answer-${n}`
        const body = { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text }] }
        const saved = JSON.stringify({ itemId, sequence: n, revision: 1, observedAt: n, body })
        insert.run(itemId, n, n, 'message', null, null, saved)
      }
    })
    const anchors = {
      turnIds: ['turn-1'],
      itemIds: ['turn-1'],
      anchorsOnly: true,
      withoutToolOutput: true
    }
    const readReply = (prepared: boolean) => ({
      type: 'read',
      id: 1,
      result: readJournalDomainOperationWindow(scope, {
        ...anchors,
        ...(prepared ? { slackAnswers: true } : {})
      })
    })
    expect(limitJournalReaderReply(readReply(false)).type).toBe('read')
    expect(() => {
      readReply(true)
    }).toThrow(/journal operation window .* exceeds/)
  } finally {
    db.close()
  }
})
