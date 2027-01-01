import { afterEach, expect, it, vi } from 'vitest'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import {
  HOST_TEST_NOW,
  HOST_TEST_SESSION as SESSION
} from '../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { setStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { createStructuredMailboxPointerHost } from './structured-mailbox-pointer-host'

let rig: QueuedMessageTestRig | undefined
afterEach(async () => {
  setStructuredAgentSessionHost(null)
  await rig?.dispose()
  rig = undefined
  vi.restoreAllMocks()
  vi.useRealTimers()
})

// PR #60806 (#60783): every settle pass deleted a handed-over card again, each a durable no-op receipt.
it('withdraws a card only while the queue still holds it', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(HOST_TEST_NOW)
  rig = await createQueuedMessageTestRig()
  setStructuredAgentSessionHost(rig.host)
  await rig.workingSend()
  const queued = rig.send('mail to hand over', 'queue-if-active')
  expect(await queued.result).toMatchObject({ ok: true, value: { queued: {} } })
  expect(await rig.sendNow(queued.id)).toMatchObject({ ok: true })
  const deletes = vi.spyOn(rig.host.queued, 'queuedMessageDelete')
  const mailbox = createStructuredMailboxPointerHost()

  expect(await mailbox.withdraw(SESSION, queued.id)).toEqual({ kind: 'waiting' })
  expect(await mailbox.withdraw(SESSION, queued.id)).toEqual({ kind: 'waiting' })
  expect(deletes).toHaveBeenCalledTimes(0)

  await rig.settleRejected(await rig.handoffId(queued.id), 'provider unavailable')
  expect(await mailbox.withdraw(SESSION, queued.id)).toEqual({ kind: 'withdrawn' })
  expect(deletes).toHaveBeenCalledTimes(1)
})

it('withdraws a card whose admission is still in the session lane', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(HOST_TEST_NOW)
  rig = await createQueuedMessageTestRig()
  setStructuredAgentSessionHost(rig.host)
  await rig.workingSend()
  const queued = rig.send('mail still admitting', 'queue-if-active')
  const withdrawn = createStructuredMailboxPointerHost().withdraw(SESSION, queued.id)

  expect(await queued.result).toMatchObject({ ok: true, value: { queued: {} } })
  expect(await withdrawn).toEqual({ kind: 'withdrawn' })
})
