import { expect, it } from 'vitest'
import Database from '../../../sqlite/sync-database'
import { migrateJournalDomainSchema } from '../database/journal-domain-schema'
import { nextJournalDomainQueueCard } from './journal-domain-submission-consume'

it('keeps a delayed steer out of a replacement turn and releases it when idle', () => {
  const db = new Database(':memory:')
  try {
    migrateJournalDomainSchema(db)
    db.prepare(
      "INSERT INTO journal_chat_state(session_id,workspace_id,epoch) VALUES('chat','workspace','epoch')"
    ).run()
    db.prepare(`INSERT INTO journal_queue_cards(session_id,epoch,message_id,revision,state,position,payload_json)
      VALUES('chat','epoch','follow-up',1,'waiting',1,?)`).run(
      JSON.stringify({
        holdReason: null,
        deliveryMode: 'steer',
        steerIntoTurnItemId: 'person',
        body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'Follow up' }] }
      })
    )
    const next = (activeTurnItemId?: string) =>
      nextJournalDomainQueueCard(
        db,
        { sessionId: 'chat', epoch: 'epoch' },
        {
          reopenFloor: null,
          now: 0,
          automatic: true,
          steer: activeTurnItemId !== undefined,
          activeTurnItemId
        }
      )
    expect(next('person')).toMatchObject({ card: { messageId: 'follow-up' } })
    expect(next('automation')).toEqual({ kind: 'selected', card: null })
    expect(next()).toMatchObject({ card: { messageId: 'follow-up' } })
  } finally {
    db.close()
  }
})
