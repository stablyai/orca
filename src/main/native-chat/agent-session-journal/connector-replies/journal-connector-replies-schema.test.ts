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

it('probes unsent replies without turnStartedAt while excluding unclaimed usage-limit pauses, other accounts, and refused delivery ids', () => {
  dir = mkdtempSync(join(tmpdir(), 'orca-reply-unsent-'))
  const db = new Database(join(dir, 'journal.db'))
  ensureJournalConnectorRepliesSchema(db)
  const ins = db.prepare(`INSERT INTO journal_connector_replies
    (account,delivery_id,source,external_id,session_id,epoch,message_id,queued,outcome,cut_kind,claim_message_id,sent_at,turn_started_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`)
  const add = (ext: string, id: string, o: Record<string, string | number> = {}) =>
    ins.run(
      o.acct ?? 'a',
      id,
      'slack',
      ext,
      's1',
      'e',
      `m-${id}`,
      0,
      o.out ?? null,
      o.cut ?? null,
      o.claim ?? null,
      o.sent ?? null,
      o.turn ?? null
    )
  const probe = (
    ext: string,
    s = 's1',
    turn?: number,
    o?: { account?: string; excludeDeliveryIds?: readonly string[] }
  ) => hasUnsentJournalConnectorReply(db, s, { source: 'slack', externalId: ext }, turn, o)

  add('T1:C1:1', 'd-active')
  add('T1:C1:2', 'd-filled', { out: 'answered', turn: 100 })
  add('T1:C1:3', 'd-restart', { cut: 'restart' })
  add('T1:C1:4', 'd-limit', { cut: 'usage_limit' })
  add('T1:C1:7', 'd-limit-claimed', { cut: 'usage_limit', claim: 'm-cont' })
  add('T1:C1:5', 'd-limit-filled', { out: 'failed', cut: 'usage_limit', turn: 200 })
  add('T1:C1:6', 'd-sent', { out: 'answered', sent: 999, turn: 300 })
  add('T1:C1:8', 'd-other', { acct: 'other-acct', out: 'answered', turn: 400 })

  expect([
    probe('T1:C1:1'),
    probe('T1:C1:2'),
    probe('T1:C1:3'),
    probe('T1:C1:4'),
    probe('T1:C1:7'),
    probe('T1:C1:5'),
    probe('T1:C1:6'),
    probe('T1:C1:1', 's2')
  ]).toEqual([true, true, true, false, true, true, false, false])
  expect([
    probe('T1:C1:8', 's1', undefined, { account: 'a' }),
    probe('T1:C1:8', 's1', undefined, { account: 'other-acct' }),
    probe('T1:C1:2', 's1', undefined, { account: 'a', excludeDeliveryIds: ['d-filled'] }),
    probe('T1:C1:2', 's1', undefined, { account: 'a', excludeDeliveryIds: ['d-unrelated'] }),
    probe('T1:C1:2', 's1', undefined, { account: 'a', excludeDeliveryIds: [] }),
    probe('T1:C1:2', 's1', 100),
    probe('T1:C1:2', 's1', 999)
  ]).toEqual([false, true, false, true, true, true, false])
  db.close()
})
