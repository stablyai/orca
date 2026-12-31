import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import Database from '../../../sqlite/sync-database'
import {
  enqueueFilledJournalConnectorReply,
  recordJournalConnectorReplies
} from './journal-connector-replies'
import {
  readJournalConnectorReplies,
  readOwedJournalConnectorReplies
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

it('keeps plain Feishu replies and card replies distinct across restart and duplicate delivery', () => {
  dir = mkdtempSync(join(tmpdir(), 'orca-lark-replies-'))
  const path = join(dir, 'journal.db')
  const row = {
    account: 'lark:cli_1',
    sessionId: 'chat-1',
    conversation: { source: 'lark' as const, externalId: 'cli_1:oc_1' },
    prose: '**pickup code** 004',
    filledAt: 10
  }
  const db = new Database(path)
  try {
    ensureJournalConnectorRepliesSchema(db)
    enqueueFilledJournalConnectorReply(db, { ...row, deliveryId: 'a', larkPlain: true })
    enqueueFilledJournalConnectorReply(db, { ...row, deliveryId: 'a' })
    enqueueFilledJournalConnectorReply(db, { ...row, deliveryId: 'b' })
  } finally {
    db.close()
  }
  const reopened = new Database(path)
  try {
    const page = readOwedJournalConnectorReplies(reopened, row.account, null, 10)
    expect(page.map(({ fill }) => [fill?.larkPlain, fill?.prose])).toEqual([
      [true, row.prose],
      [undefined, row.prose]
    ])
  } finally {
    reopened.close()
  }
})
