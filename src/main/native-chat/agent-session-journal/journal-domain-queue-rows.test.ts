import { expect, it } from 'vitest'
import { readJournalDomainLiveQueueRows } from './journal-domain-queue-reads'
import { messageFixture, target } from './journal-sql-message.test-fixture'
import {
  holdJournalDomainQueueRow,
  insertJournalDomainQueueRow,
  replaceJournalDomainQueueRow,
  journalDomainQueueRow
} from './journal-domain-queue-rows'

it('hides an open Blue card from older Send until a capable host replaces its program', () => {
  const { db } = messageFixture()
  try {
    const read = () => journalDomainQueueRow(db, target, 'blue')!
    const previousState = () =>
      db.prepare("SELECT state FROM journal_queue_cards WHERE message_id='blue'").get()?.state
    const open = () => readJournalDomainLiveQueueRows(db, target).map(({ card }) => card.state)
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
    expect(previousState()).toBe('withdrawn')
    expect(open()).toEqual(['waiting'])
    expect(read().card.holdReason).toBeNull()
    holdJournalDomainQueueRow(db, target, read(), 'delivery_unconfirmed')
    expect(read().card.holdReason).toBe('delivery_unconfirmed')
    holdJournalDomainQueueRow(db, target, read(), null)
    expect(previousState()).toBe('withdrawn')
    expect(open()).toEqual(['waiting'])
    const waiting = read()
    expect(waiting.card.options?.cyberAccessProgram).toBe('daybreakBlue')
    expect(waiting.card.holdReason).toBeNull()
    replaceJournalDomainQueueRow(db, target, waiting, { ...waiting.card, state: 'returned' })
    expect(previousState()).toBe('withdrawn')
    expect(open()).toEqual(['returned'])
    const returned = read()
    replaceJournalDomainQueueRow(db, target, returned, {
      ...returned.card,
      state: 'waiting',
      options: { model: 'alpha', cyberAccessProgram: 'standard' }
    })
    expect(previousState()).toBe('waiting')
    expect(open()).toEqual(['waiting'])
  } finally {
    db.close()
  }
})
