import { expect, it } from 'vitest'
import Database from '../../sqlite/sync-database'
import { queueBatchCompatibility } from '../../../shared/agent-session/view/structured-agent-session-queue-batch'
import { migrateJournalDomainSchema } from './journal-domain-schema'
import {
  holdJournalDomainQueueRow,
  insertJournalDomainQueueRow,
  journalDomainQueueRow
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
