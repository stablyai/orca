import { expect, it, vi } from 'vitest'
import Database from '../../sqlite/sync-database'
import { migrateJournalDomainSchema } from './journal-domain-schema'
import { nextJournalDomainQueueCard } from './journal-domain-submission-consume'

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
      card(0, { agent: 'codex' })
      for (let index = 1; index <= count; index++) {
        card(index)
      }
      const statements = vi.spyOn(db, 'prepare')
      const pick = nextJournalDomainQueueCard(db, target, {
        reopenFloor: null,
        now: 0,
        steer: false,
        automatic: true,
        picksWaitFor: 'claude'
      })
      expect(pick).toEqual({ kind: 'selected', card: null })
      const pages = statements.mock.calls.filter(([sql]) =>
        sql.includes('FROM journal_queue_cards AS card')
      )
      expect(pages).toHaveLength(2)
    } finally {
      db.close()
    }
  }
)
