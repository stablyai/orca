import { expect, it } from 'vitest'
import { journalChatBusy } from './journal-forgotten-chats'
import { readAutomationQueueCards } from './journal-message-chats'
import { readJournalDomainLiveQueueRows } from './journal-domain-queue-reads'
import { messageFixture, target } from './journal-sql-message.test-fixture'
import {
  holdJournalDomainQueueRow,
  insertJournalDomainQueueRow,
  replaceJournalDomainQueueRow,
  journalDomainQueueRow
} from './journal-domain-queue-rows'

it('keeps Blue work visible to cleanup but rejects a legacy dispatch even after recovery', () => {
  const { db } = messageFixture()
  try {
    const read = () => journalDomainQueueRow(db, target, 'blue')!
    const previousState = () =>
      db.prepare("SELECT state FROM journal_queue_cards WHERE message_id='blue'").get()?.state
    // The released writer changes state and revision without knowing the program.
    const legacy = (state: string) =>
      db
        .prepare(`UPDATE journal_queue_cards SET state=?,revision=revision+1,
        payload_json=json_set(payload_json,'$.holdReason',NULL) WHERE message_id='blue'`)
        .run(state)
    const open = () => readJournalDomainLiveQueueRows(db, target).map(({ card }) => card.state)
    insertJournalDomainQueueRow(db, target, {
      messageId: 'blue',
      position: 1,
      body: {
        kind: 'message',
        role: 'user',
        blocks: [{ type: 'text', text: 'queued' }],
        origin: 'automation-run',
        automationRun: {
          runId: 'run',
          automation: {
            id: 'rule',
            name: 'Scheduled',
            enabled: true,
            nextRunAt: 0,
            updatedAt: 0,
            dtstart: 0,
            rrule: 'FREQ=HOURLY',
            workspaceId: null
          },
          trigger: 'scheduled',
          instructionsLength: 6
        }
      },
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
    expect(previousState()).toBe('waiting')
    expect(open()).toEqual(['waiting'])
    expect(journalChatBusy(db, target.sessionId, Number.MAX_SAFE_INTEGER)).toBe(true)
    const pending = () => readAutomationQueueCards(db, { automationId: 'rule', reuseSendIds: [] })
    expect(pending().map((entry) => entry.runId)).toEqual(['run'])
    legacy('waiting')
    expect(
      db
        .prepare(
          "SELECT json_extract(payload_json,'$.holdReason') AS reason FROM journal_queue_cards WHERE message_id='blue'"
        )
        .get()?.reason
    ).toBe('requires_daybreak_blue')
    expect(read().card.holdReason).toBeNull()
    expect(() => legacy('dispatched')).toThrow(/Daybreak/)
    holdJournalDomainQueueRow(db, target, read(), 'delivery_unconfirmed')
    expect(read().card.holdReason).toBe('delivery_unconfirmed')
    holdJournalDomainQueueRow(db, target, read(), null)
    expect(previousState()).toBe('waiting')
    expect(open()).toEqual(['waiting'])
    const waiting = read()
    expect(waiting.card.options?.cyberAccessProgram).toBe('daybreakBlue')
    expect(waiting.card.holdReason).toBeNull()
    replaceJournalDomainQueueRow(db, target, waiting, { ...waiting.card, state: 'dispatched' })
    legacy('returned')
    expect(previousState()).toBe('returned')
    expect(() => legacy('dispatched')).toThrow(/Daybreak/)
    expect(open()).toEqual(['returned'])
    expect(journalChatBusy(db, target.sessionId, Number.MAX_SAFE_INTEGER)).toBe(true)
    expect(pending().map((entry) => entry.runId)).toEqual(['run'])
    const returned = read()
    replaceJournalDomainQueueRow(db, target, returned, {
      ...returned.card,
      state: 'waiting',
      options: { model: 'alpha', cyberAccessProgram: 'standard' }
    })
    expect(previousState()).toBe('waiting')
    expect(open()).toEqual(['waiting'])
    legacy('dispatched')
    expect(previousState()).toBe('dispatched')
  } finally {
    db.close()
  }
})
