import { afterEach, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runJournalTransaction } from '../database/journal-database'
import { openJournalDomainDatabase } from '../database/journal-domain-database'
import { installJournalEndedTurnCounts } from '../database/journal-ended-turn-counts'
import { readJournalSqlRunOnlyChats } from './journal-sql-run-only-chats'

const dir = mkdtempSync(join(tmpdir(), 'run-only-chats-'))
afterEach(() => rmSync(dir, { recursive: true, force: true }))

it('keeps a chat run-only, but not single-turn, once it answers another agent', () => {
  const { db } = openJournalDomainDatabase(join(dir, 'journal.db'))
  runJournalTransaction(db, (writer) => installJournalEndedTurnCounts(writer))
  db.exec(
    `INSERT INTO journal_chat_state(session_id,workspace_id,epoch) VALUES('chat','workspace','e')`
  )
  const insert = db.prepare(
    `INSERT INTO journal_items(session_id,epoch,item_id,ordinal,revision,sequence,sequence_index,owner_fence,
      kind,message_role,turn_marker,lifecycle_state,turn_id,payload_json) VALUES('chat','e',?,?,1,?,0,1,?,?,?,?,?,?)`
  )
  const message = (at: number, body: object) =>
    insert.run(`m${at}`, at, at, 'message', 'user', 0, null, null, JSON.stringify({ body }))
  const endedTurn = (at: number) =>
    insert.run(`t${at}`, at, at, 'turn', null, 1, 'completed', `turn-${at}`, '{}')

  message(1, { automationRun: { runId: 'run' } })
  endedTurn(2)
  expect(readJournalSqlRunOnlyChats(db, ['chat'])).toEqual([
    ['chat', { runId: 'run', singleTurn: true }]
  ])

  message(3, { from: { kind: 'agent' } })
  endedTurn(4)
  expect(readJournalSqlRunOnlyChats(db, ['chat'])).toEqual([
    ['chat', { runId: 'run', singleTurn: false }]
  ])
  db.close()
})
