import { expect, it } from 'vitest'
import { selectOrchestrationPointerBatch } from '../../mailbox/terminal-pointer/mailbox-pointer-eligibility'
import { OrchestrationDb } from '../orchestration-db'
import type { MessageType } from '../orchestration-records'
import type { MailQueuePosition } from './message-priority-order'
import { selectUndeliveredMailOwnership } from './undelivered-inbox-query'

function busyMailbox() {
  const db = new OrchestrationDb(':memory:')
  const run = db.runs.createRun({
    objective: 'busy coordinator',
    coordinatorHandle: null,
    coordinatorPaneKey: null
  })
  const mailbox = `run:${run.id}`
  const send = (
    subject: string,
    priority: 'normal' | 'high' | 'urgent' = 'normal',
    body = '',
    payload?: string,
    type?: MessageType
  ) =>
    db.messages.insertMessage({
      runId: run.id,
      from: 'term_peer',
      to: mailbox,
      subject,
      body,
      payload,
      priority,
      type
    })
  return { db, run, mailbox, send }
}

it('hands over urgent and high mail from behind a full page of older mail, oldest first in the batch', () => {
  const { db, run, mailbox, send } = busyMailbox()
  for (let index = 1; index <= 60; index++) {
    send(`normal ${index}`)
  }
  send('high 1', 'high')
  send('urgent 1', 'urgent')
  send('high 2', 'high')
  send('urgent 2', 'urgent')
  const newest = send('normal 61')
  const first = ['urgent 1', 'urgent 2', 'high 1', 'high 2', 'normal 1', 'normal 2']
  const chronological = ['normal 1', 'normal 2', 'high 1', 'urgent 1', 'high 2', 'urgent 2']
  const subjects = (rows: { subject: string }[]) => rows.map(({ subject }) => subject)

  expect(subjects(db.inbox.getUndeliveredUnreadMessages(mailbox, undefined, { limit: 6 }))).toEqual(
    first
  )
  expect(subjects(db.runDeliveries.getUnreadRunMailbox(run.id, 6))).toEqual(chronological)
  expect(db.inbox.getUndeliveredUnreadSequence(mailbox, {})).toBe(newest.sequence)

  const batch = db.mailboxDeliveries.takeMailboxDelivery({
    runId: run.id,
    mailboxHandle: mailbox,
    consumerGeneration: run.consumer_generation,
    limit: 6,
    taker: { kind: 'terminal', handle: 'term_coordinator' }
  })
  expect(subjects(batch?.messages ?? [])).toEqual(chronological)
  expect(subjects(db.runDeliveries.getUnreadRunMailbox(run.id, 2))).toEqual([
    'normal 3',
    'normal 4'
  ])
  db.close()
})

it('hands over no more text than an agent sees of one command, and leaves the rest unread', () => {
  const { db, run, mailbox, send } = busyMailbox()
  const report = '报告'.repeat(1_600)
  const numbers = Object.fromEntries(Array.from({ length: 100 }, (_, index) => [index, 1]))
  const emptyLists = JSON.stringify({ a: Array.from({ length: 3_800 }, () => []) })
  const sent = [
    send('normal 1', 'normal', report),
    send('normal 2', 'normal', report),
    send('normal 3', 'normal', report),
    send('urgent', 'urgent', report),
    send('longer than a batch', 'normal', report.repeat(5)),
    // `--json` escapes quotes; plain text escapes carriage returns and indents every line.
    send('quotes', 'normal', '"'.repeat(7_500)),
    send('normal 4', 'normal', report),
    send('Windows line ends', 'normal', '\r\n'.repeat(2_100)),
    send('normal 5', 'normal', report),
    // Plain text repeats the outer key in front of every number.
    send('nested payload', 'normal', '', JSON.stringify({ ['key'.repeat(50)]: numbers })),
    // Plain text prints an empty list as `none`.
    send('empty lists 1', 'normal', '', emptyLists),
    send('empty lists 2', 'normal', '', emptyLists)
  ]
  const reader = {
    runId: run.id,
    mailboxHandle: mailbox,
    consumerGeneration: run.consumer_generation
  }
  const read = (wakeTypes?: MessageType[]) =>
    db.mailboxDeliveries
      .takeMailboxDelivery({
        ...reader,
        wakeTypes,
        taker: { kind: 'terminal', handle: 'term_coordinator' }
      })
      ?.messages.map(({ subject }) => subject)

  const announced = selectOrchestrationPointerBatch({
    db,
    mailboxHandle: mailbox,
    waiters: undefined,
    reservedTypes: undefined
  })
  expect(announced.messages.map(({ subject }) => subject)).toEqual(['urgent', 'normal 1'])

  // An older version left everything in one unfinished batch.
  const unfinished = db.mailboxDeliveries.getOrCreateMailboxDelivery(reader)!.delivery
  db.db
    .prepare('UPDATE deliveries SET message_ids = ? WHERE id = ?')
    .run(JSON.stringify(sent.map(({ id }) => id)), unfinished.id)
  expect(Array.from({ length: 11 }, () => read())).toEqual([
    ['normal 1', 'urgent'],
    ['normal 2', 'normal 3'],
    ['longer than a batch'],
    ['quotes'],
    ['normal 4'],
    ['Windows line ends'],
    ['normal 5'],
    ['nested payload'],
    ['empty lists 1'],
    ['empty lists 2'],
    undefined
  ])

  // A check that waits for a report gets it, though older mail alone fills the batch.
  for (const subject of ['status 1', 'status 2', 'status 3']) {
    send(subject, 'normal', report)
  }
  send('report', 'normal', '', undefined, 'worker_done')
  expect([read(['worker_done']), read(['worker_done']), read(), read()]).toEqual([
    ['status 1', 'status 2', 'report'],
    undefined,
    ['status 3'],
    undefined
  ])
  db.close()
})

it('pages through mixed priorities without skipping or repeating a message', () => {
  const { db, mailbox, send } = busyMailbox()
  const normal = [send('n1'), send('n2')]
  const high = [send('h1', 'high'), send('h2', 'high'), send('h3', 'high')]
  const urgent = [send('u1', 'urgent')]
  normal.push(send('n3'))

  const seen: string[] = []
  let after: MailQueuePosition | undefined
  for (;;) {
    const page = selectUndeliveredMailOwnership(db, mailbox, undefined, { after, limit: 2 })
    after = page.at(-1)
    if (!after) {
      break
    }
    seen.push(...page.map(({ id }) => id))
  }
  expect(seen).toEqual([...urgent, ...high, ...normal].map(({ id }) => id))
  db.close()
})
