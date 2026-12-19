import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import Database from '../../../sqlite/sync-database'
import { recordJournalConnectorReplies } from './journal-connector-replies'
import {
  hasUnsentJournalConnectorReply,
  readJournalConnectorReplies
} from './journal-connector-replies-read'
import { ensureJournalConnectorRepliesSchema } from './journal-connector-replies-schema'

let dir = ''
afterEach(() => rmSync(dir, { recursive: true, force: true }))

it('reads a row an older build left as the older quiet rule, and records new rows as trailing', () => {
  dir = mkdtempSync(join(tmpdir(), 'orca-reply-schema-'))
  const db = new Database(join(dir, 'journal.db'))
  // The table as a build before quiet_rule made it, with a pending row of its own.
  db.exec(`CREATE TABLE journal_connector_replies (account TEXT NOT NULL, delivery_id TEXT NOT NULL,
    source TEXT NOT NULL, external_id TEXT NOT NULL, session_id TEXT NOT NULL, epoch TEXT NOT NULL,
    message_id TEXT NOT NULL, queued INTEGER NOT NULL, outcome TEXT, answer_delivery_id TEXT,
    turn_item_id TEXT, prose TEXT, failure_json TEXT, links_json TEXT, filled_at INTEGER,
    sent_at INTEGER, PRIMARY KEY(account, delivery_id)) WITHOUT ROWID`)
  db.exec(`INSERT INTO journal_connector_replies
    (account,delivery_id,source,external_id,session_id,epoch,message_id,queued)
    VALUES('a','old','slack','slack:T1:C1:1.2','chat-1','e','m0',0)`)
  ensureJournalConnectorRepliesSchema(db)
  recordJournalConnectorReplies(db, { sessionId: 'chat-1', epoch: 'e' }, 'm1', false, {
    kind: 'message',
    role: 'user',
    blocks: [{ type: 'text', text: 'fix it' }],
    connectorDelivery: {
      account: 'a',
      conversation: { source: 'slack', externalId: 'slack:T1:C1:1.2' },
      deliveryId: 'new'
    }
  })
  const rules = Object.fromEntries(
    readJournalConnectorReplies(db).map((row) => [row.deliveryId, row.quietRule ?? null])
  )
  db.close()
  expect(rules).toEqual({ old: null, new: 'trailing' })
})

it('probes unsent replies without turnStartedAt while excluding unfilled usage-limit pauses', () => {
  dir = mkdtempSync(join(tmpdir(), 'orca-reply-unsent-'))
  const db = new Database(join(dir, 'journal.db'))
  ensureJournalConnectorRepliesSchema(db)
  const insert = db.prepare(`INSERT INTO journal_connector_replies
    (account,delivery_id,source,external_id,session_id,epoch,message_id,queued,outcome,cut_kind,sent_at,turn_started_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`)
  const conv = (ext: string) => ({ source: 'slack', externalId: ext })

  // Unfilled active turn -> true.
  insert.run('a', 'd-active', 'slack', 'T1:C1:1', 's1', 'e', 'm1', 0, null, null, null, null)
  // Filled unsent -> true.
  insert.run('a', 'd-filled', 'slack', 'T1:C1:2', 's1', 'e', 'm2', 0, 'answered', null, null, 100)
  // Unfilled restart cut -> true.
  insert.run('a', 'd-restart', 'slack', 'T1:C1:3', 's1', 'e', 'm3', 0, null, 'restart', null, null)
  // Unfilled usage-limit pause -> false (must not starve an asked question card).
  insert.run(
    'a',
    'd-limit',
    'slack',
    'T1:C1:4',
    's1',
    'e',
    'm4',
    0,
    null,
    'usage_limit',
    null,
    null
  )
  // Filled usage-limit row (outcome ready to send) -> true.
  insert.run(
    'a',
    'd-limit-filled',
    'slack',
    'T1:C1:5',
    's1',
    'e',
    'm5',
    0,
    'failed',
    'usage_limit',
    null,
    200
  )
  // Already sent -> false.
  insert.run('a', 'd-sent', 'slack', 'T1:C1:6', 's1', 'e', 'm6', 0, 'answered', null, 999, 300)

  expect(hasUnsentJournalConnectorReply(db, 's1', conv('T1:C1:1'))).toBe(true)
  expect(hasUnsentJournalConnectorReply(db, 's1', conv('T1:C1:2'))).toBe(true)
  expect(hasUnsentJournalConnectorReply(db, 's1', conv('T1:C1:3'))).toBe(true)
  expect(hasUnsentJournalConnectorReply(db, 's1', conv('T1:C1:4'))).toBe(false)
  expect(hasUnsentJournalConnectorReply(db, 's1', conv('T1:C1:5'))).toBe(true)
  expect(hasUnsentJournalConnectorReply(db, 's1', conv('T1:C1:6'))).toBe(false)
  expect(hasUnsentJournalConnectorReply(db, 's2', conv('T1:C1:1'))).toBe(false)
  // Existing turnStartedAt overload stays exact.
  expect(hasUnsentJournalConnectorReply(db, 's1', conv('T1:C1:2'), 100)).toBe(true)
  expect(hasUnsentJournalConnectorReply(db, 's1', conv('T1:C1:2'), 999)).toBe(false)
  db.close()
})
