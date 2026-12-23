import { expect, it } from 'vitest'
import Database from '../../../sqlite/sync-database'
import { localReplyText } from '../../../external-conversations/local-connector-replies'
import { ensureJournalConnectorRepliesSchema } from './journal-connector-replies-schema'
import {
  fillJournalConnectorReplies,
  recordJournalConnectorReplies
} from './journal-connector-replies'
import { readJournalConnectorReplies } from './journal-connector-replies-read'

it('checks a saved failure again, so a row can’t put words in the line', () => {
  const db = new Database(':memory:')
  ensureJournalConnectorRepliesSchema(db)
  const row = { account: 'a', deliveryId: 'd1' }
  recordJournalConnectorReplies(db, { sessionId: 'chat-1', epoch: 'e' }, 'd1', false, {
    kind: 'message',
    role: 'user',
    blocks: [{ type: 'text', text: 'run it' }],
    connectorDelivery: { ...row, conversation: { source: 'telegram', externalId: '1:2' } }
  })
  const failure = {
    category: 'agent_error' as const,
    agentName: 'Claude',
    cause: 'unavailable' as const,
    httpStatus: 503
  }
  fillJournalConnectorReplies(
    db,
    [{ ...row, outcome: 'failed', answerDeliveryId: 'd1', failure }],
    1
  )
  const line = () => localReplyText(readJournalConnectorReplies(db)[0]!.fill!, 'Scout')
  expect(line()).toBe(
    'Claude is unavailable right now (error 503), so Scout stopped. Send again in a moment.'
  )
  db.prepare('UPDATE journal_connector_replies SET failure_json=?').run(
    JSON.stringify({ ...failure, httpStatus: 'gateway.corp.internal' })
  )
  expect(line()).toBe('Claude is unavailable right now, so Scout stopped. Send again in a moment.')
  db.close()
})
