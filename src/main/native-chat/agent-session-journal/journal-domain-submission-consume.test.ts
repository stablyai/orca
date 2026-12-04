import { expect, it } from 'vitest'
import Database from '../../sqlite/sync-database'
import { migrateJournalDomainSchema } from './journal-domain-schema'
import { nextJournalDomainQueueCard } from './journal-domain-submission-consume'

// A card whose payload isn't JSON is refused past a waiting pick, as it is anywhere else.
it.each([1, 70])('refuses a corrupt card %i places past a waiting pick', (gap) => {
  const db = new Database(':memory:')
  try {
    migrateJournalDomainSchema(db)
    db.prepare(
      `INSERT INTO journal_chat_state(session_id,workspace_id,epoch) VALUES('chat','workspace','epoch')`
    ).run()
    const insert = db.prepare(`INSERT INTO journal_queue_cards(session_id,epoch,message_id,revision,
      state,position,payload_json) VALUES('chat','epoch',?,1,'waiting',?,?)`)
    const card = (index: number, targetSelection?: { agent: string }) => {
      const messageId = `m${String(index).padStart(5, '0')}`
      const payload = {
        messageId,
        state: 'waiting',
        position: index,
        holdReason: null,
        deliveryMode: 'queue',
        body: { text: `card ${index}` },
        ...(targetSelection ? { targetSelection } : {})
      }
      insert.run(messageId, index, JSON.stringify(payload))
    }
    card(0, { agent: 'codex' })
    for (let index = 1; index < gap; index++) {
      card(index)
    }
    insert.run('corrupt', gap, '{')
    expect(() =>
      nextJournalDomainQueueCard(
        db,
        { sessionId: 'chat', epoch: 'epoch' },
        { reopenFloor: null, now: 0, steer: false, automatic: true, picksWaitFor: 'claude' }
      )
    ).toThrow(SyntaxError)
  } finally {
    db.close()
  }
})
