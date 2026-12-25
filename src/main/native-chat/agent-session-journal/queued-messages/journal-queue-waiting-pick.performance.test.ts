import { expect, it, vi } from 'vitest'
import Database from '../../../sqlite/sync-database'
import { migrateJournalDomainSchema } from '../database/journal-domain-schema'
import { nextJournalDomainQueueCard } from '../submissions/journal-domain-submission-consume'
import { buildJournalDeferredIndexes } from '../database/journal-deferred-indexes'

// #56507: past a pick waiting on owed work, a person's cards are filtered in SQL, not paged through.
it.each([100, 1_000])(
  'reads two queue pages past a waiting pick with %i cards behind it',
  (count) => {
    const db = new Database(':memory:')
    const target = { sessionId: 'chat', epoch: 'epoch' }
    try {
      migrateJournalDomainSchema(db)
      db.prepare(
        `INSERT INTO journal_chat_state(session_id,workspace_id,epoch) VALUES('chat','workspace','epoch')`
      ).run()
      const insert =
        db.prepare(`INSERT INTO journal_queue_cards(session_id,epoch,message_id,revision,
      state,position,payload_json) VALUES('chat','epoch',?,1,'waiting',?,?)`)
      const card = (index: number, targetSelection?: { agent: string }) => {
        const messageId = `m${String(index).padStart(5, '0')}`
        insert.run(
          messageId,
          index,
          JSON.stringify({
            messageId,
            state: 'waiting',
            position: index,
            holdReason: null,
            deliveryMode: 'queue',
            body: { text: `card ${index}` },
            ...(targetSelection ? { targetSelection } : {})
          })
        )
      }
      // Agent cards already dispatched stay in the journal; the index never visits them.
      const dispatched = db.prepare(`INSERT INTO journal_queue_cards(session_id,epoch,message_id,
        revision,state,position,payload_json) VALUES('chat','epoch',?,1,'dispatched',?,?)`)
      for (let index = 0; index < count; index++) {
        const messageId = `d${String(index).padStart(5, '0')}`
        dispatched.run(
          messageId,
          count + 1 + index,
          JSON.stringify({ messageId, body: { text: 'done', from: { kind: 'agent' } } })
        )
      }
      card(0, { agent: 'codex' })
      for (let index = 1; index <= count; index++) {
        card(index)
      }
      // Open leaves the index out; the selection is the same before it is built (#53792).
      expect(
        db.prepare(`SELECT 1 FROM sqlite_master WHERE name='journal_queue_agent_cards'`).get()
      ).toBeUndefined()
      const before = nextJournalDomainQueueCard(db, target, {
        reopenFloor: null,
        now: 0,
        steer: false,
        automatic: true,
        picks: { owner: 'claude', owes: true }
      })
      expect(buildJournalDeferredIndexes(db)).toBe(true)
      const statements = vi.spyOn(db, 'prepare')
      const pick = nextJournalDomainQueueCard(db, target, {
        reopenFloor: null,
        now: 0,
        steer: false,
        automatic: true,
        picks: { owner: 'claude', owes: true }
      })
      expect(pick).toEqual({ kind: 'selected', card: null })
      expect(before).toEqual(pick)
      const pages = statements.mock.calls.filter(([sql]) =>
        sql.includes('FROM journal_queue_cards AS card')
      )
      expect(pages).toHaveLength(2)
      // The later page visits only agent cards through the partial index, never every payload.
      const later = String(pages[1]![0])
      const plan = db
        .prepare(`EXPLAIN QUERY PLAN ${later}`)
        .all(...Array.from({ length: (later.match(/\?/g) ?? []).length }, () => null))
      expect(JSON.stringify(plan)).toContain('journal_queue_agent_cards')
      // Only queued cards are indexed, so dispatched agent cards never pile up behind a pick.
      const index = db
        .prepare(`SELECT sql FROM sqlite_master WHERE name='journal_queue_agent_cards'`)
        .get()
      expect(String(index?.sql)).toContain("state IN ('waiting','returned')")
    } finally {
      db.close()
    }
  }
)

// #56507: with switching off the shared selector reads no sender field.
it('reads no sender field when picks do not apply', () => {
  const db = new Database(':memory:')
  try {
    migrateJournalDomainSchema(db)
    db.prepare(
      `INSERT INTO journal_chat_state(session_id,workspace_id,epoch) VALUES('chat','workspace','epoch')`
    ).run()
    const statements = vi.spyOn(db, 'prepare')
    nextJournalDomainQueueCard(
      db,
      { sessionId: 'chat', epoch: 'epoch' },
      { reopenFloor: null, now: 0, steer: false, automatic: true }
    )
    const pages = statements.mock.calls.filter(([sql]) =>
      sql.includes('FROM journal_queue_cards AS card')
    )
    expect(pages.length).toBeGreaterThan(0)
    for (const [sql] of pages) {
      expect(sql).not.toContain('from_kind')
      expect(sql).not.toContain('body.from.kind')
    }
  } finally {
    db.close()
  }
})
