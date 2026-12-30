import { afterEach, expect, it, vi } from 'vitest'
import {
  hostTestSendParams,
  HOST_TEST_SESSION as SESSION
} from './structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'

// The host says why it reopened a chat's queue: a restart's hold stays releasable for the person
// later, while closing the chat holds its cards until the person acts.
let rig: QueuedMessageTestRig

afterEach(() => rig.dispose())

it('a late send cannot reopen a journal on a retired host', async () => {
  rig = await createQueuedMessageTestRig({ restartable: true })
  const previous = rig.host
  await rig.restartHostProcess()
  await rig.queuePause()
  const params = hostTestSendParams('late message')
  params.envelope.expectedRuntimeFence = rig.store.getConversation(SESSION)!.currentFence
  const result = await previous.send(QUEUED_RIG_CALLER, params)
  expect(result).toMatchObject({ ok: false, refusal: { code: 'agent_session_ownership_unknown' } })
  expect(await rig.submission(params.envelope.clientOperationId)).toBeUndefined()
})

it('a suspended open cannot recover the replacement host’s new message as abandoned', async () => {
  rig = await createQueuedMessageTestRig({ restartable: true })
  await rig.restartHostProcess()
  const database = rig.host.deps.journalDatabase
  const open = database.openSession.bind(database)
  const entered = Promise.withResolvers<void>()
  const resume = Promise.withResolvers<void>()
  vi.spyOn(database, 'openSession').mockImplementationOnce(async (...args) => {
    entered.resolve()
    await resume.promise
    return open(...args)
  })
  const stale = rig.host.history({ sessionId: SESSION, direction: 'tail' })
  await entered.promise
  await rig.restartHostProcess()
  const fresh = rig.send('still pending', 'queue-if-active', {
    internal: true,
    fence: rig.store.getConversation(SESSION)!.currentFence
  })
  const received = await fresh.result
  resume.resolve()
  await expect(stale).rejects.toMatchObject({
    refusal: { code: 'agent_session_ownership_unknown' }
  })
  expect(received.ok).toBe(true)
  expect(await rig.journal().reads.submission(fresh.id)).toMatchObject({ dispatchState: 'pending' })
})
