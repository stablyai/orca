import { expect, it } from 'vitest'
import Database from '../../../sqlite/sync-database'
import { migrateJournalDomainSchema } from './journal-domain-migrations'
import { JOURNAL_DOMAIN_SCHEMA_001 } from './journal-domain-schema-001'
import {
  backfillJournalWaitingCards,
  journalWaitingCardsCoverage,
  journalWaitingCardsReady
} from './journal-waiting-cards-index'

const SESSION = 'waiting-index-session'
const EPOCH = 'epoch-1'

it('maintains journal_waiting_cards held/mail classification across triggers, deep JSON, and pre-v2 backfill', () => {
  const db = new Database(':memory:')
  try {
    migrateJournalDomainSchema(db)
    expect(journalWaitingCardsReady(db, SESSION, EPOCH)).toBe(true)
    db.prepare(
      `INSERT INTO journal_chat_state(session_id,workspace_id,epoch,last_sequence) VALUES(?,'ws-1',?,1)`
    ).run(SESSION, EPOCH)

    const mailPayload = JSON.stringify({
      holdReason: null,
      body: { from: { kind: 'agent', orchestration: { message: 'mail-notice' } } }
    })
    const heldMailPayload = JSON.stringify({
      holdReason: 'user',
      body: { from: { kind: 'agent', orchestration: { message: 'mail-notice' } } }
    })
    let deep: unknown = 0
    for (let i = 0; i < 1_005; i++) {
      deep = [deep]
    }
    const deepPayload = JSON.stringify({ holdReason: 'user', deep })

    const readRows = () =>
      db
        .prepare(
          'SELECT message_id, held, mail, position FROM journal_waiting_cards WHERE session_id=? AND epoch=? ORDER BY position, message_id'
        )
        .all(SESSION, EPOCH)

    const ins = db.prepare(
      `INSERT INTO journal_queue_cards(session_id,epoch,message_id,revision,state,position,payload_json) VALUES(?,?,?,1,?,?,?)`
    )
    ins.run(SESSION, EPOCH, 'c-ret', 'returned', 1, 'NOT_VALID_JSON')
    expect(readRows()).toEqual([])

    ins.run(SESSION, EPOCH, 'c-mail', 'waiting', 2, mailPayload)
    expect(readRows()).toEqual([{ message_id: 'c-mail', held: 0, mail: 1, position: 2 }])

    // Holding, moving, deep-JSON fallback (>1,000 nesting -> held=0, mail=1), and withdrawal keep the side table exact.
    db.prepare(
      `UPDATE journal_queue_cards SET payload_json=?, position=3 WHERE session_id=? AND epoch=? AND message_id='c-mail'`
    ).run(heldMailPayload, SESSION, EPOCH)
    expect(readRows()).toEqual([{ message_id: 'c-mail', held: 1, mail: 1, position: 3 }])

    db.prepare(
      `UPDATE journal_queue_cards SET payload_json=? WHERE session_id=? AND epoch=? AND message_id='c-mail'`
    ).run(deepPayload, SESSION, EPOCH)
    expect(readRows()).toEqual([{ message_id: 'c-mail', held: 0, mail: 1, position: 3 }])

    db.prepare(
      `UPDATE journal_queue_cards SET state='withdrawn' WHERE session_id=? AND epoch=? AND message_id='c-mail'`
    ).run(SESSION, EPOCH)
    expect(readRows()).toEqual([])

    // Verify covering partial index plan for mail-only waiting lookups.
    const plan = db
      .prepare(
        `EXPLAIN QUERY PLAN SELECT message_id FROM journal_waiting_cards INDEXED BY journal_waiting_cards_mail
         WHERE session_id=? AND epoch=? AND held=0 AND mail=1 ORDER BY position, message_id LIMIT 1`
      )
      .all(SESSION, EPOCH)
      .map((row) => String(row.detail))
      .join(' ')
    expect(plan).toContain('COVERING INDEX journal_waiting_cards_mail')
  } finally {
    db.close()
  }

  // Pre-upgrade v2 DB with >256 queue rows upgrades without scanning and advances durably page by page.
  const preDb = new Database(':memory:')
  try {
    preDb.exec(
      `${JOURNAL_DOMAIN_SCHEMA_001};
       PRAGMA user_version = 2;
       INSERT INTO journal_chat_state(session_id,workspace_id,epoch,last_sequence) VALUES('${SESSION}','ws-1','${EPOCH}',1);`
    )
    const ins = preDb.prepare(
      `INSERT INTO journal_queue_cards(session_id,epoch,message_id,revision,state,position,payload_json) VALUES(?,?,?,1,?,?,?)`
    )
    preDb.exec('BEGIN')
    for (let i = 1; i <= 300; i++) {
      ins.run(
        SESSION,
        EPOCH,
        `q-${i}`,
        i === 1 ? 'waiting' : 'returned',
        i,
        i === 1 ? '{"holdReason":null,"body":{}}' : 'NOT_VALID_JSON'
      )
    }
    preDb.exec('COMMIT')
    migrateJournalDomainSchema(preDb)
    expect(journalWaitingCardsCoverage(preDb, SESSION, EPOCH)).toEqual({ kind: 'none' })
    expect(backfillJournalWaitingCards(preDb, SESSION)).toEqual({
      kind: 'waiting-cards-page',
      more: true
    })
    expect(journalWaitingCardsCoverage(preDb, SESSION, EPOCH).kind).toBe('prefix')
    expect(backfillJournalWaitingCards(preDb, SESSION)).toEqual({
      kind: 'waiting-cards-page',
      more: false
    })
    expect(journalWaitingCardsCoverage(preDb, SESSION, EPOCH)).toEqual({ kind: 'full' })
  } finally {
    preDb.close()
  }
})
