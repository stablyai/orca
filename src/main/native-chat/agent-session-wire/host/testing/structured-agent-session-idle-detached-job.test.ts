import { expect, it } from 'vitest'
import type { ProviderDetachedJobs } from '../../../../provider-process/provider-detached-jobs'
import {
  HOST_TEST_NOW as NOW,
  HOST_TEST_SESSION as SESSION
} from './structured-agent-session-host-test-data.test-fixture'
import { createQueuedMessageTestRig } from './structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'

const IDLE_MS = 30 * 60_000

it('holds automatic stops while a job the agent left behind runs, and never a person’s close', async () => {
  let now = NOW
  let jobs: ProviderDetachedJobs = 'running'
  const rig = await createQueuedMessageTestRig({
    now: () => now,
    restartable: true,
    idleSweep: { intervalMs: 60 * 60_000, idleMs: () => IDLE_MS },
    hostDeps: { readDetachedJobs: async () => jobs }
  })
  try {
    const { sessions, lifetime } = rig.host.collaboratorsForTests()
    const running = () => sessions.get(SESSION)?.child?.phase === 'ready'
    await eventually(() => expect(running()).toBe(true))

    now += IDLE_MS + 1
    await lifetime.idleSweep.tick()
    await rig.host.releaseIdleSession(SESSION)
    expect(running()).toBe(true)

    jobs = 'none'
    now += IDLE_MS + 1
    await lifetime.idleSweep.tick()
    expect(running()).toBe(false)

    jobs = 'running'
    await rig.workingSend()
    await eventually(() => expect(running()).toBe(true))
    await rig.host.close(SESSION, 'user-close')
    expect(running()).toBe(false)
  } finally {
    await rig.dispose()
  }
})
