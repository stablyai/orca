import { expect, it } from 'vitest'
import { messageFixture, target } from './journal-sql-message.test-fixture'
import {
  holdJournalDomainQueueRow,
  insertJournalDomainQueueRow,
  journalDomainQueueRow
} from './journal-domain-queue-rows'

it('holds Blue for older queue readers without clearing a real hold on a capable host', () => {
  const { db } = messageFixture()
  try {
    const read = () => journalDomainQueueRow(db, target, 'blue')!
    const storedHold = () =>
      db
        .prepare(
          "SELECT json_extract(payload_json, '$.holdReason') AS reason FROM journal_queue_cards WHERE message_id='blue'"
        )
        .get()?.reason
    insertJournalDomainQueueRow(db, target, {
      messageId: 'blue',
      position: 1,
      body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'queued' }] },
      fingerprint: '',
      state: 'waiting',
      holdReason: null,
      returnedReason: null,
      returnedRejection: null,
      consumedAs: null,
      queuedAt: null,
      optionsAgent: 'codex',
      options: { model: 'alpha', cyberAccessProgram: 'daybreakBlue' }
    })
    expect(storedHold()).toBe('requires_daybreak_blue')
    expect(read().card.holdReason).toBeNull()
    holdJournalDomainQueueRow(db, target, read(), 'delivery_unconfirmed')
    expect(read().card.holdReason).toBe('delivery_unconfirmed')
    holdJournalDomainQueueRow(db, target, read(), null)
    expect(storedHold()).toBe('requires_daybreak_blue')
    expect(read().card.options?.cyberAccessProgram).toBe('daybreakBlue')
    expect(read().card.holdReason).toBeNull()
  } finally {
    db.close()
  }
})
