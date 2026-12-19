import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { OrchestrationDb } from '../../db/orchestration-db'
import { Chat, lane, SESSION, MAILBOX, drain } from './structured-mail-lane.test-fixture'
let db: OrchestrationDb
let chat: Chat
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  db = new OrchestrationDb(':memory:')
  chat = new Chat()
})
afterEach(() => {
  db.close()
  vi.useRealTimers()
})

it('holds threaded reports across early passes, then admits one card with the action and every original', async () => {
  const runId = db.createRun({
    objective: 'reports',
    coordinatorHandle: MAILBOX,
    coordinatorPaneKey: null,
    coordinatorOrcaSessionId: SESSION
  }).id
  const mailbox = `run:${runId}`
  const delivery = lane(db, chat, undefined, undefined, { mailbox })
  const mail = { runId, to: mailbox, from: 'term_other', subject: 'finished' }
  const first = db.insertMessage({ ...mail, purpose: 'report', body: 'report one' })
  const second = db.insertMessage({
    ...mail,
    purpose: 'report',
    threadId: first.id,
    replyTo: first.id,
    payload: '{"result":"passed"}',
    body: 'report two'
  })
  delivery.deliverForHandle(mailbox)
  await drain()
  expect(chat.handed()).toEqual([])
  const act = db.insertMessage({ ...mail, purpose: 'act', body: 'please review' })
  delivery.deliverForHandle(mailbox)
  await drain()
  expect(chat.handed()).toEqual([[act.id]])
  const card = JSON.stringify([...chat.cards.values()][0]!.body.blocks)
  expect(card).toContain(first.id)
  expect(card).toContain(second.id)
  expect(card).toContain('passed')
  expect(card).toContain('thread_id')
  expect(card).toContain('reply_to')
  expect(card).toContain('please review')
  delivery.deliverForHandle(mailbox)
  await drain(60000)
  expect(chat.handed()).toEqual([[act.id]])
})

it.each(['before', 'after'] as const)(
  'keeps the release intact on a crash %s admission',
  async (when) => {
    const runId = db.createRun({
      objective: 'reports',
      coordinatorHandle: MAILBOX,
      coordinatorPaneKey: null,
      coordinatorOrcaSessionId: SESSION
    }).id
    const mailbox = `run:${runId}`
    const message = { runId, to: mailbox, from: 'term_sender', subject: 'regular' }
    const ids = Array.from(
      { length: 55 },
      (_, i) => db.insertMessage({ ...message, purpose: 'report', body: String(i) }).id
    )
    chat.crash = when
    db.reports.start(1, (handle) =>
      lane(db, chat, undefined, undefined, { mailbox }).deliverForHandle(handle)
    )
    await drain(60_000)
    chat.crash = null
    lane(db, chat, undefined, undefined, { mailbox }).deliverForHandle(mailbox)
    await drain()
    expect(chat.handed()).toEqual([[ids[0]]])
    const body = JSON.stringify([...chat.cards.values()][0]!.body.blocks)
    const delivered = db.getMessageById(ids[0]!)?.delivered_at
    expect(delivered).toEqual(expect.any(String))
    for (const id of ids) {
      expect(body).toContain(id)
      expect(db.getMessageById(id)).toMatchObject({ read: 1, delivered_at: delivered })
    }
  }
)
