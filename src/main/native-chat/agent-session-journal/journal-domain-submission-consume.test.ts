import { expect, it } from 'vitest'
import Database from '../../sqlite/sync-database'
import type { AgentMessageSource } from '../../../shared/agent-session/journal/agent-session-message-source'
import { migrateJournalDomainSchema } from './journal-domain-schema'
import { nextJournalDomainQueueCard } from './journal-domain-submission-consume'
import { journalMailSenderKey } from './journal-writer-host-facts'

const MAIL: AgentMessageSource = {
  kind: 'agent',
  senders: [],
  orchestration: { message: 'mail-notice', mailbox: 'mailbox', dispatchId: null, messages: [] }
}

it('holds mail behind an older card that waits for the turn boundary', () => {
  const db = new Database(':memory:')
  try {
    migrateJournalDomainSchema(db)
    db.prepare(
      `INSERT INTO journal_chat_state(session_id,workspace_id,epoch) VALUES('chat','workspace','epoch')`
    ).run()
    const insert = db.prepare(`INSERT INTO journal_queue_cards(session_id,epoch,message_id,revision,
      state,position,payload_json) VALUES('chat','epoch',?,1,'waiting',?,?)`)
    const card = (messageId: string, position: number, from?: AgentMessageSource) =>
      insert.run(
        messageId,
        position,
        JSON.stringify({
          messageId,
          state: 'waiting',
          position,
          holdReason: null,
          deliveryMode: 'queue',
          body: { text: messageId, ...(from ? { from } : {}) }
        })
      )
    const next = (steer: boolean) =>
      nextJournalDomainQueueCard(
        db,
        { sessionId: 'chat', epoch: 'epoch' },
        {
          reopenFloor: null,
          now: 0,
          steer,
          automatic: true,
          mail: [[journalMailSenderKey(MAIL), 'owed']]
        }
      )

    card('person', 0)
    card('mail', 1, MAIL)
    // The person's card cannot join a running turn; mail behind it waits for the boundary too.
    expect(next(true)).toEqual({ kind: 'selected', card: null })
    // At the boundary the older card goes first.
    expect(next(false)).toMatchObject({ kind: 'selected', card: { messageId: 'person' } })

    db.prepare(`DELETE FROM journal_queue_cards`).run()
    card('mail', 0, MAIL)
    card('person', 1)
    // Mail older than the person's card still joins the running turn in queue order.
    expect(next(true)).toMatchObject({ kind: 'selected', card: { messageId: 'mail' } })
  } finally {
    db.close()
  }
})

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
