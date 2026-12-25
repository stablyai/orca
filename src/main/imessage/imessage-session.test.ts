import { expect, it } from 'vitest'
import { harness, launches, scripts } from './imessage-session.test-fixture'

it.each(['phone', 'email'] as const)(
  'admits only the stored %s owner after reopening with a prefixed handle',
  async (kind) => {
    const h = await harness(kind)
    await h.reboot()
    h.writer
      .prepare('UPDATE handle SET id=? WHERE ROWID=1')
      .run(kind === 'phone' ? 'tel:+14155550123' : 'E:Owner@Example.test')
    const other = h.add('outsider', 0)
    h.writer.prepare('UPDATE message SET handle_id=2 WHERE ROWID=?').run(other)
    h.add('question', 0)
    await h.poll()
    expect(h.turns).toEqual(['question'])
    await h.complete()
    await h.poll()
    await h.poll()
    expect(h.replies).toEqual(['Done'])
  }
)

it.each([false, true])(
  'fences paused and removed conversations across restart, separate=%s',
  async (dedicated) => {
    const h = await harness(dedicated)
    await h.poll()
    expect(h.state()).toMatchObject({
      status: 'connected',
      dedicated,
      address: 'self@example.test'
    })
    await h.manage('open')
    expect(launches.at(-1)).toEqual([
      '/usr/bin/open',
      '-b',
      'com.apple.MobileSMS',
      dedicated ? 'sms:owner%40example.test' : 'sms:self%40example.test'
    ])
    const old = h.state().generation
    await h.manage('pause')
    h.add('while paused', 0)
    await h.reboot()
    await h.poll()
    expect(h.state().status).toBe('paused')
    await h.manage('resume')
    await expect(h.manage('remove', old)).rejects.toThrow('IMESSAGE_CONNECTION_CHANGED')
    h.add('after resume', 0)
    await h.poll()
    expect(h.turns).toEqual(['after resume'])
    await h.manage('remove')
    expect((await h.restore()).binding).toBeUndefined()
  }
)

it('reports uncertain delivery durably and does not double send on resume', async () => {
  const h = await harness()
  h.add('question', 0)
  await h.poll()
  scripts.push('ORCA_SEND_STARTED')
  await h.complete()
  await h.poll()
  await h.reboot()
  expect(h.state()).toMatchObject({ status: 'paused', deliveryUnknown: true })
  await h.manage('resume')
  await h.poll()
  expect(h.replies).toEqual([])
})

it('resumes after deletion and answers a new message with a reused row ID once', async () => {
  const h = await harness()
  h.add('deleted', 0)
  h.writer.exec("UPDATE message SET service='SMS' WHERE ROWID=2")
  await h.poll()
  h.writer.exec(
    'DELETE FROM chat_message_join WHERE message_id=2; DELETE FROM message WHERE ROWID=2'
  )
  await h.poll()
  h.add('new question', 0)
  await h.poll()
  await h.complete()
  await h.poll()
  await h.poll()
  expect(h.turns).toEqual(['new question'])
  expect(h.replies).toEqual(['[Scout] Done'])
})

it.each([
  ['(-1743)', 'permission', undefined],
  ['(1001)', 'paused', 'chat'],
  ['(1004)', 'paused', 'account'],
  ['(-600)', 'paused', 'not-ready']
])(
  'backs off and keeps the owed reply when a pre-send check fails with %s',
  async (error, status, problem) => {
    const h = await harness()
    h.add('question', 0)
    await h.poll()
    await h.complete()
    scripts.push(error, error, error)
    await h.poll()
    await h.poll()
    h.advance(2000)
    await h.poll()
    h.advance(2000)
    await h.poll()
    expect(h.state().status).toBe('connected')
    h.advance(2000)
    await h.poll()
    expect(h.state()).toMatchObject({ status, problem, deliveryUnknown: false })
    h.advance(60000)
    await h.poll()
    await h.poll()
    expect(h.replies).toEqual(['[Scout] Done'])
  }
)

async function owedReply() {
  const h = await harness()
  h.add('question', 0)
  await h.poll()
  await h.complete()
  return h
}

it('never retries a timeout before the marker pipe drains', async () => {
  const h = await owedReply()
  scripts.push('')
  await h.poll()
  h.advance(60000)
  await h.poll()
  expect(h.replies).toEqual([])
  expect(h.state().deliveryUnknown).toBe(true)
})

it.each(['pause', 'export'])('preserves an uncertain send across concurrent %s', async (action) => {
  const h = await owedReply()
  const started = Promise.withResolvers<void>()
  const done = Promise.withResolvers<void>()
  h.hooks.after = async (kind) => {
    if (kind === (action === 'pause' ? 'reply' : 'positions')) {
      started.resolve()
      await done.promise
    }
  }
  scripts.push('ORCA_SEND_STARTED')
  if (action === 'pause') {
    const sending = h.poll()
    await started.promise
    await h.manage('pause')
    done.resolve()
    await sending
    await h.reboot()
    expect(h.state().deliveryUnknown).toBe(true)
  } else {
    const exporting = h.diagnostics()
    await started.promise
    await h.poll()
    done.resolve()
    expect(JSON.parse(await exporting)).toMatchObject({
      state: 'paused',
      reason: 'delivery-unknown',
      retry: { nextCheckInMs: null }
    })
  }
})
