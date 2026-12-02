import { afterEach, beforeEach, expect, it } from 'vitest'
import { OrchestrationDb } from '../orchestration-db'
import {
  botRequestOfMail,
  hasOpenBotRequestDelegation,
  linkBotRequestDelegation,
  recoverLocalBotRequestDelegations
} from './bot-request-delegations'

let db: OrchestrationDb
beforeEach(() => {
  db = new OrchestrationDb(':memory:')
})
afterEach(() => db.close())

function request(): string {
  const admission = db.admitBotRequest({
    rootKey: 'root',
    fromBotId: 'asker',
    toBotId: 'helper',
    purpose: 'handoff',
    depth: 1,
    record: '{}',
    message: { from: 'term_upstream', to: 'term_asker', subject: 'Handoff', type: 'handoff' }
  })
  if (admission.kind !== 'sent') {
    throw new Error('Expected a new request')
  }
  return admission.message.id
}

it('recovers exact return attribution when an older build stored the outcome and reply', () => {
  const parent = request()
  const child = request()
  linkBotRequestDelegation(db, child, { id: parent, taker: 'terminal:term_asker' })
  db.db
    .prepare("INSERT INTO bot_request_outcomes (message_id, outcome) VALUES (?, 'answered')")
    .run(child)
  const mail = {
    from: 'term_helper',
    to: 'term_asker',
    subject: 'Re: Handoff',
    threadId: 'shared_thread',
    replyTo: child
  }
  const unrelated = db.insertMessage(mail)
  const reply = db.insertMessage({
    ...mail,
    payload: JSON.stringify({ requestId: child, botAnswer: { next: 'Pass it on' } })
  })
  db.markAsRead([reply.id], { kind: 'orca' })

  recoverLocalBotRequestDelegations(db)

  expect(hasOpenBotRequestDelegation(db, parent)).toBe(false)
  expect(
    db.db.prepare('SELECT awaiting FROM bot_requests WHERE message_id = ?').get(parent)
  ).toEqual({ awaiting: 1 })
  expect(botRequestOfMail(db, reply.id)).toBe(parent)
  expect(botRequestOfMail(db, unrelated.id)).toBeNull()
})
