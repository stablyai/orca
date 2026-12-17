import { afterEach, expect, it } from 'vitest'
import { HOST_TEST_SESSION as SESSION } from './structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'

// A non-force close judged in the lane must see a send already accepted but not yet in the journal.
let rig: QueuedMessageTestRig

afterEach(() => rig.dispose())

async function eventually(check: () => boolean): Promise<void> {
  for (let i = 0; i < 200 && !check(); i++) {
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  expect(check()).toBe(true)
}

it('refuses a non-force close when a send was accepted before the lane judged it', async () => {
  rig = await createQueuedMessageTestRig()
  const host = rig.host
  const { runtimeState } = host.collaboratorsForTests()
  await eventually(() => {
    const child = host.collaboratorsForTests().sessions.get(SESSION)?.child
    if (child?.phase === 'starting') {
      rig.proveOpen()
    }
    return child?.phase === 'ready'
  })
  await new Promise((resolve) => setTimeout(resolve, 200))
  await eventually(() => !runtimeState.hasDeliveryWork(SESSION))

  const judged: string[] = []
  const admit = (work: { state: string }) => {
    judged.push(work.state)
    return work.state === 'idle'
  }
  const openLane = Promise.withResolvers<void>()
  const laneHeld = host.serialize(SESSION, () => openLane.promise)
  const closing = host.close(SESSION, 'user-close', admit).catch(() => 'refused')
  const sent = rig.send('hello')
  openLane.resolve()
  await laneHeld

  expect(await closing).toBe('refused')
  expect(judged).toEqual(['busy'])
  await sent.result
})
