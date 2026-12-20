import { expect, it } from 'vitest'
import Database from '../../sqlite/sync-database'
import { queueBatchCompatibility } from '../../../shared/agent-session/view/structured-agent-session-queue-batch'
import { migrateJournalDomainSchema } from './journal-domain-schema'
import {
  holdJournalDomainQueueRow,
  insertJournalDomainQueueRow,
  journalDomainQueueRow,
  replaceJournalDomainQueueRow
} from './journal-domain-queue-rows'
import { createJournalReducerState } from './projection/journal-reducer'
import { readJournalLegacyCards } from './queued-messages/journal-queue-import'

const target = { sessionId: 'chat', epoch: 'epoch' }
const body = {
  kind: 'message' as const,
  role: 'user' as const,
  blocks: [{ type: 'text' as const, text: 'review' }]
}

it('keeps custom agent cards held for older batch readers across pause and resume', () => {
  const db = new Database(':memory:')
  try {
    migrateJournalDomainSchema(db)
    db.exec(`CREATE TRIGGER journal_keep_custom_agent_hold BEFORE UPDATE ON journal_queue_cards
      WHEN NEW.state = 'returned' BEGIN SELECT RAISE(ABORT, 'old return guard'); END`)
    migrateJournalDomainSchema(db)
    const options = { interactionMode: 'opencode:reviewer', model: 'model-a', effort: 'high' }
    insertJournalDomainQueueRow(db, target, {
      messageId: 'one',
      position: 1,
      body,
      fingerprint: '',
      state: 'waiting',
      holdReason: null,
      returnedReason: null,
      returnedRejection: null,
      consumedAs: null,
      queuedAt: null,
      options
    })
    const read = () => journalDomainQueueRow(db, target, 'one')!
    const stored = () =>
      JSON.parse(
        String(db.prepare('SELECT payload_json FROM journal_queue_cards').get()?.payload_json)
      )
    expect(stored()).toMatchObject({ holdReason: 'requires_opencode_agent', options })
    holdJournalDomainQueueRow(db, target, read(), 'send_failed')
    expect(read().card.holdReason).toBe('send_failed')
    holdJournalDomainQueueRow(db, target, read(), null)
    expect(stored().holdReason).toBe('requires_opencode_agent')
    expect(queueBatchCompatibility([read().card], 'opencode')).toMatchObject({ options })

    // The previous writer clears the hold on both a delayed steer and an immediate send.
    const legacyTransition = db.prepare(`UPDATE journal_queue_cards SET state = ?,
      payload_json = json_set(payload_json, '$.holdReason', NULL)`)
    expect(() => legacyTransition.run('waiting')).toThrow('compatible Orca')
    expect(() => legacyTransition.run('dispatched')).toThrow('compatible Orca')
    legacyTransition.run('returned')
    expect(read().card).toMatchObject({ state: 'returned', holdReason: null, options })
    const first = {
      body,
      holdReason: null,
      queuedAt: null,
      targetSelection: { agent: 'claude' as const }
    }
    const switchToOpenCode = { ...first, targetSelection: { agent: 'opencode' as const } }
    const batch = (last: Parameters<typeof queueBatchCompatibility>[0][number]) =>
      queueBatchCompatibility([first, switchToOpenCode, last], 'opencode', true)
    expect(batch(stored())).toEqual({ block: 'held' })
    expect(stored()).toMatchObject({ holdReason: 'requires_opencode_agent', options })
    db.exec('DROP TRIGGER journal_hold_returned_agent')
    legacyTransition.run('returned')
    migrateJournalDomainSchema(db)
    expect(batch(stored())).toEqual({ block: 'held' })
    expect(read().card).toMatchObject({ state: 'returned', holdReason: null, options })
    expect(() => legacyTransition.run('dispatched')).toThrow('compatible Orca')
    const prior = read()
    replaceJournalDomainQueueRow(db, target, prior, {
      ...prior.card,
      state: 'dispatched',
      consumedAs: 'attempt'
    })
    expect(read().card).toMatchObject({ state: 'dispatched', options })
  } finally {
    db.close()
  }
})

it('keeps malformed and unsupported legacy settings blocked after reconstruction', () => {
  const db = new Database(':memory:')
  try {
    db.exec(
      'CREATE TABLE queued_messages(session_id, message_id, position, body_json, fingerprint, state, options_json)'
    )
    const insert = db.prepare(
      "INSERT INTO queued_messages VALUES ('chat', ?, ?, ?, '', 'waiting', ?)"
    )
    insert.run('one', 1, JSON.stringify(body), '{')
    insert.run('two', 2, JSON.stringify(body), '{"interactionMode":"unknown"}')
    const cards = readJournalLegacyCards(db, createJournalReducerState('chat', 'epoch'))
    expect(cards).toHaveLength(2)
    for (const card of cards) {
      expect(queueBatchCompatibility([card], 'opencode')).toEqual({ block: 'settings' })
    }
  } finally {
    db.close()
  }
})
