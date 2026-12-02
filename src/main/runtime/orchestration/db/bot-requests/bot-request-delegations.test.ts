import { afterEach, beforeEach, expect, it } from 'vitest'
import { OrchestrationDb } from '../orchestration-db'
import {
  botRequestOfMail,
  hasOpenBotRequestDelegation,
  linkBotRequestDelegation,
  recoverBotRequestDelegations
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

  recoverBotRequestDelegations(db)

  expect(hasOpenBotRequestDelegation(db, parent)).toBe(false)
  expect(
    db.db.prepare('SELECT awaiting FROM bot_requests WHERE message_id = ?').get(parent)
  ).toEqual({ awaiting: 1 })
  expect(botRequestOfMail(db, reply.id)).toBe(parent)
  expect(botRequestOfMail(db, unrelated.id)).toBeNull()
})

it('a withdrawn child is left for the reconciler to tell, so its parent is not released silently', () => {
  const parent = request()
  const child = request()
  linkBotRequestDelegation(db, child, { id: parent, taker: 'session:relay' })
  db.markAsReadAndDelivered([child], { kind: 'dropped', why: 'withdrawn' })
  expect(db.getBotRequestOutcome(child)).toBeNull()
  expect(
    db.db.prepare('SELECT taken_by, awaiting FROM bot_requests WHERE message_id = ?').get(child)
  ).toEqual({ taken_by: 'dropped:withdrawn', awaiting: 1 })
  expect(hasOpenBotRequestDelegation(db, parent)).toBe(true)
})

it('deleting a held child releases its parent, and deleting the parent drops its links', () => {
  const parent = request()
  const child = request()
  linkBotRequestDelegation(db, child, { id: parent, taker: 'session:relay' })
  db.db.prepare('DELETE FROM messages WHERE id = ?').run(child)
  expect(
    db.db.prepare('SELECT taken_by, awaiting FROM bot_requests WHERE message_id = ?').get(parent)
  ).toEqual({ taken_by: 'session:relay', awaiting: 1 })
  const second = request()
  linkBotRequestDelegation(db, second, { id: parent, taker: 'session:relay' })
  db.db.prepare('DELETE FROM messages WHERE id = ?').run(parent)
  expect(db.db.prepare('SELECT COUNT(*) AS n FROM bot_request_delegations').get()).toEqual({ n: 0 })
})

it('a child an older build read without recording a taker is taken by its chat on recovery', () => {
  const parent = request()
  const child = db.admitBotRequest({
    rootKey: 'child',
    fromBotId: 'relay',
    toBotId: 'helper',
    purpose: 'handoff',
    depth: 2,
    record: '{}',
    message: { from: 'relay', to: 'orca_session_id:helper-chat', subject: 'Child', type: 'handoff' }
  })
  if (child.kind !== 'sent') {
    throw new Error('Expected a new request')
  }
  linkBotRequestDelegation(db, child.message.id, { id: parent, taker: 'session:relay' })
  db.db.prepare('UPDATE messages SET read = 1 WHERE id = ?').run(child.message.id)
  recoverBotRequestDelegations(db)
  expect(
    db.db
      .prepare('SELECT taken_by, awaiting FROM bot_requests WHERE message_id = ?')
      .get(child.message.id)
  ).toEqual({ taken_by: 'session:helper-chat', awaiting: 1 })
})
