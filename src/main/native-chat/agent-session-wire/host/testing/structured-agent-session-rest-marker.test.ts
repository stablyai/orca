import { afterEach, expect, it, vi } from 'vitest'
import { agentSessionRecordRestValid } from '../../../../../shared/agent-session/lifecycle/leases/agent-session-rested-at'
import type { StructuredAgentSessionStopEnding } from '../../termination/structured-agent-session-host-stop-event'
import {
  HOST_TEST_SESSION as SESSION,
  hostTestAttachParams
} from './structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'

let rig: QueuedMessageTestRig | undefined
afterEach(async () => rig?.dispose())

async function runningChat() {
  rig = await createQueuedMessageTestRig({ restartable: true })
  const { host, store } = rig
  await eventually(() =>
    expect(host.collaboratorsForTests().sessions.get(SESSION)?.child?.phase).toBe('ready')
  )
  const stop = (ending: StructuredAgentSessionStopEnding) =>
    host.serialize(SESSION, () => host.collaboratorsForTests().lifetime.stopAgent(SESSION, ending))
  const released = () =>
    eventually(() => expect(store.getRecord(SESSION)?.lease.claimStatus).toBe('released'))
  return { host, store, stop, released }
}

it('records a rest when Orca stops the agent for inactivity', async () => {
  const { store, stop, released } = await runningChat()
  const ownerFence = store.getRecord(SESSION)!.lease.runtimeFence
  await stop({ cause: 'evict', resting: true, restMark: 'inactivity' })
  await released()
  const record = store.getRecord(SESSION)!
  expect(record.restedAt).toMatchObject({
    ownerFence,
    releasedFence: record.lease.runtimeFence
  })
  expect(agentSessionRecordRestValid(record)).toBe(true)
})

it('records no rest when the stopped agent journal tail fails to drain', async () => {
  const { host, store, stop, released } = await runningChat()
  // A tail that did not land is no clean stop, so nothing may later read it as resting.
  vi.spyOn(host['runtimeState'], 'lifecycleBarrier').mockResolvedValue({
    ok: false,
    error: new Error('journal write failed')
  })
  await stop({ cause: 'evict', resting: true, restMark: 'inactivity' })
  await released()
  expect(store.getRecord(SESSION)?.restedAt).toBeUndefined()
  expect(host.collaboratorsForTests().sessions.get(SESSION)?.lastEndedChild?.rested).toBeUndefined()
})

it.each([
  ['Stop all, a provider switch or a rewind', { cause: 'evict', resting: true } as const],
  ['a host stop', { cause: 'host-stop' } as const],
  ['closing the chat', { cause: 'user-close' } as const]
])('records no rest for %s', async (_name, ending) => {
  const { store, stop, released } = await runningChat()
  await stop(ending)
  await released()
  expect(store.getRecord(SESSION)?.restedAt).toBeUndefined()
})

it('reads as a plain exit again once the agent is woken', async () => {
  const { host, store, stop, released } = await runningChat()
  await stop({ cause: 'evict', resting: true, restMark: 'inactivity' })
  await released()
  const rest = store.getRecord(SESSION)!.restedAt
  expect(
    await host.attach(
      QUEUED_RIG_CALLER,
      hostTestAttachParams(store.getRecord(SESSION)!.lease.runtimeFence)
    )
  ).toMatchObject({ ok: true })
  await eventually(() =>
    expect(host.collaboratorsForTests().sessions.get(SESSION)?.child?.phase).toBe('ready')
  )
  const woken = store.getRecord(SESSION)!
  // Never cleared: the wake's fence makes it stale, so no reader takes it for a rest.
  expect(woken.restedAt).toEqual(rest)
  expect(agentSessionRecordRestValid(woken)).toBe(false)
})
