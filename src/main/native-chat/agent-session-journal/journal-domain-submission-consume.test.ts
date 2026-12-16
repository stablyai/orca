import { expect, it } from 'vitest'
import Database from '../../sqlite/sync-database'
import { migrateJournalDomainSchema } from './journal-domain-schema'
import { nextJournalDomainQueueCard } from './journal-domain-submission-consume'

// Past a waiting pick a corrupt card reads as no sender and waits, on the first page or a later one,
// as the journal's other guarded payload filters read it; ahead of the pick the decoder refuses it.
it.each([1, 70])('holds a corrupt card %i places past a waiting pick', (gap) => {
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
    const next = () =>
      nextJournalDomainQueueCard(
        db,
        { sessionId: 'chat', epoch: 'epoch' },
        {
          reopenFloor: null,
          now: 0,
          steer: false,
          automatic: true,
          picks: { owner: 'claude', owes: true }
        }
      )
    expect(next()).toEqual({ kind: 'selected', card: null })
    insert.run('corrupt-head', -1, '{')
    expect(next).toThrow(SyntaxError)
  } finally {
    db.close()
  }
})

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
