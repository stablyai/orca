import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import Database from '../../../sqlite/sync-database'
import { migrateJournalDomainSchema } from '../database/journal-domain-schema'
import { JournalSqlScope } from '../chat-reads/journal-sql-scope'
import { removeJournalDomainRewindSuffix } from './journal-domain-rewind-removal'

const roots: string[] = []

afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})

function openJournal() {
  const dir = mkdtempSync(join(tmpdir(), 'orca-rewind-stopped-'))
  roots.push(dir)
  const db = new Database(join(dir, 'journal.db'))
  migrateJournalDomainSchema(db)
  db.prepare(
    `INSERT INTO journal_chat_state(workspace_id,session_id,epoch,last_sequence,highest_fence)
     VALUES('workspace','chat-1','e',20,1)`
  ).run()
  const item = (itemId: string, sequence: number) =>
    db
      .prepare(
        `INSERT INTO journal_items(session_id,epoch,item_id,ordinal,revision,sequence,sequence_index,owner_fence,hidden,root,kind,message_role,payload_json)
       VALUES('chat-1','e',?,1,1,?,0,1,0,1,'message','user','{}')`
      )
      .run(itemId, sequence)
  const attempt = (messageId: string, itemId: string, stopped: number, covers: number) =>
    db
      .prepare(
        `INSERT INTO journal_submission_attempts(session_id,epoch,message_id,attempt_sequence,attempt_index,current,item_id,ordinal,submitted_at,accepted_sequence,dispatch_state,stopped_history,covers_stopped_history,fingerprint,payload_json)
       VALUES('chat-1','e',?,1,1,1,?,?,100,20,'accepted',?,?,?, '{}')`
      )
      .run(messageId, itemId, 20, stopped, covers, `fp-${messageId}`)
  return { db, item, attempt }
}

describe('journal rewind suffix removal', () => {
  it('clears stopped-history evidence the cut removed and keeps survivors', () => {
    const { db, item, attempt } = openJournal()
    item('a-0', 9)
    item('c-3', 10)
    item('m-1', 12)
    attempt('msg-4', 'a-0', 0, 1)
    attempt('msg-3', 'c-3', 1, 0)
    attempt('msg-1', 'm-1', 1, 0)

    removeJournalDomainRewindSuffix(
      new JournalSqlScope(db, 'chat-1', 'e'),
      {
        floor: 0,
        boundary: { sequence: 11, sequenceIndex: 0, ordinal: 0 },
        nativeId: '',
        byTurnRecord: true
      },
      0,
      21,
      0,
      undefined
    )

    expect(
      db
        .prepare(`SELECT item_id FROM journal_items WHERE hidden=0 ORDER BY item_id`)
        .all()
        .map((row) => row.item_id)
    ).toEqual(['a-0', 'c-3'])
    expect(
      db
        .prepare(
          `SELECT message_id FROM journal_submission_attempts
        WHERE current=1 AND stopped_history=1 ORDER BY message_id`
        )
        .all()
        .map((row) => row.message_id)
    ).toEqual(['msg-3'])
    expect(
      db
        .prepare(
          `SELECT message_id FROM journal_submission_attempts
        WHERE current=1 AND covers_stopped_history=1 ORDER BY message_id`
        )
        .all()
        .map((row) => row.message_id)
    ).toEqual(['msg-4'])
  })
})
