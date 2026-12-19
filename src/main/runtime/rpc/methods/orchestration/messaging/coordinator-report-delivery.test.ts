import { afterEach, expect, it } from 'vitest'
import { createOrchestrationRpcHarness } from '../rpc-test-harness'

const harness = createOrchestrationRpcHarness()
afterEach(() => harness.cleanup())

it('a held send and reply survive peek and check, then one consuming check returns the whole release', async () => {
  const { db, ctx, activeRunId } = harness.setup()
  const from = 'term_coord'
  const to = `run:${activeRunId}`
  const send = { from, to, subject: 'update', body: 'done', purpose: 'report' }
  const check = { terminal: from, terminalPaneKey: harness.coordinatorPaneKey, run: activeRunId }
  const payload = '{"progress":75}'
  const receipt = await harness.call('orchestration.send', { ...send, payload }, ctx)
  expect(receipt).toMatchObject({ message: { held: true, dueAt: expect.any(String) } })
  const original = db.insertMessage({ from: to, to, subject: 'previous', body: 'previous' })
  const reply = await harness.call(
    'orchestration.reply',
    { from, id: original.id, body: 'second', purpose: 'report' },
    ctx
  )
  expect(reply).toMatchObject({ message: { held: true, thread_id: original.id } })
  expect(await harness.call('orchestration.check', { ...check, peek: true }, ctx)).toMatchObject({
    messages: [],
    heldReports: [{ held: true }, { held: true }]
  })
  expect(await harness.call('orchestration.check', check, ctx)).toMatchObject({
    messages: [],
    heldReports: [{ held: true }, { held: true }]
  })
  await harness.call('orchestration.send', { ...send, purpose: 'act', body: 'review' }, ctx)
  const reports = [
    {
      body: 'done',
      payload,
      to_handle: to,
      run_id: activeRunId,
      type: 'status',
      priority: 'normal'
    },
    { body: 'second', thread_id: original.id, reply_to: original.id }
  ]
  for (const peek of [true, false]) {
    expect(
      await harness.call('orchestration.check', { ...check, peek, format: true }, ctx)
    ).toMatchObject({
      messages: [{ body: 'review', reports }],
      formatted: expect.stringContaining(JSON.stringify(payload))
    })
  }
  expect(db.getUnreadRunMailbox(activeRunId!)).toEqual([])
  expect(db.getInbox().map((message) => message.read)).toEqual([1, 1, 1, 1])
})

it('reserves peek for deliverable mail even with a full page of older held reports', async () => {
  const { db, ctx, activeRunId } = harness.setup()
  const mail = { from: 'term_coord', to: `run:${activeRunId}`, subject: 'update' }
  const heldReports = Array.from({ length: 100 }, () => ({
    id: db.insertMessage({ ...mail, purpose: 'report' }).id
  }))
  const visible = db.insertMessage(mail)
  const check = {
    terminal: mail.from,
    terminalPaneKey: harness.coordinatorPaneKey,
    run: activeRunId
  }
  expect(await harness.call('orchestration.check', { ...check, peek: true }, ctx)).toMatchObject({
    count: 1,
    messages: [{ id: visible.id }],
    heldReports
  })
  expect(db.getUnreadRunMailbox(activeRunId!).map((m) => m.id)).toEqual([visible.id])
})

it('keeps a release over the inline budget intact behind one native pointer', async () => {
  const { db, ctx, activeRunId } = harness.setup()
  const to = `run:${activeRunId}`
  const from = 'term_coord'
  const bodies = Array.from({ length: 4 }, (_, i) => String(i) + 'x'.repeat(70000))
  for (const body of bodies) {
    db.insertMessage({ from, to, subject: 'large', body, purpose: 'report' })
  }
  const action = db.insertMessage({
    from,
    to,
    subject: 'next',
    body: 'please review',
    purpose: 'act'
  })
  const { structuredMailMessage } =
    await import('../../../../orchestration/mailbox/structured-mail/structured-mail-source')
  const card = structuredMailMessage({
    db,
    mailboxHandle: to,
    dispatchId: null,
    message: action,
    cliCommand: 'orca',
    senderSnapshot: () => ({ name: 'peer', agent: null }),
    followUp: undefined
  })
  expect(card.whole).toBe(false)
  expect(db.getUndeliveredUnreadMessages(to)).toHaveLength(1)
  const receipt = await harness.call(
    'orchestration.check',
    { terminal: from, terminalPaneKey: harness.coordinatorPaneKey, run: activeRunId },
    ctx
  )
  expect(receipt).toMatchObject({ messages: [{ reports: bodies.map((body) => ({ body })) }] })
})

it('replies to a middle member at its original Run without consuming either sibling', async () => {
  const { db, ctx, activeRunId } = harness.setup()
  const other = db.createRun({
    objective: 'peer',
    coordinatorHandle: 'term_peer',
    coordinatorPaneKey: null
  })
  const to = `run:${activeRunId}`
  const sender = `run:${other.id}`
  const [first, middle, last] = ['a', 'b', 'c'].map((subject) =>
    db.insertMessage({ runId: activeRunId, from: sender, to, subject, purpose: 'report' })
  )
  db.insertMessage({ from: 'term_coord', to, subject: 'release', purpose: 'act' })
  const reply = await harness.call(
    'orchestration.reply',
    { from: 'term_coord', id: middle!.id, body: 'accepted' },
    ctx
  )
  expect(reply).toMatchObject({ message: { to_handle: sender, thread_id: middle!.id } })
  expect(db.getUnreadRunMailbox(other.id)[0]?.reply_to).toBe(middle!.id)
  expect([first, middle, last].map((row) => db.getMessageById(row!.id)?.read)).toEqual([0, 1, 0])
})
