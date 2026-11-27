import { afterEach, expect, it, vi } from 'vitest'
import { AgentSessionRecoveryCapsule } from '../../../../runtime/agent-session/records/agent-session-recovery-capsule'
import { HOST_TEST_NOW } from './structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'

// A run reserved a chat's restart offer and died before settling it. The next start's automatic
// action must offer it again before reading what to continue, even when nothing else is offered.

let rig: QueuedMessageTestRig | undefined

afterEach(async () => {
  vi.restoreAllMocks()
  await rig?.dispose()
  rig = undefined
})

async function abandonedLaunch(failFirstReclaim: boolean) {
  rig = await createQueuedMessageTestRig({ recoveryCapsule: true })
  await rig.workingSend()
  await rig.host.flushAllStreamedEvents({ trigger: 'quit' })
  rig.crashRestartHostProcess()
  const offers = await rig.restartOffers()
  expect(offers).toHaveLength(1)
  // The run that just ended reserved it automatically, then died (within the lease).
  const capsule = new AgentSessionRecoveryCapsule(rig.root)
  expect(await capsule.beginResume(undefined, 'gone-run', HOST_TEST_NOW - 1, true)).toHaveLength(1)
  rig.crashRestartHostProcess()
  if (failFirstReclaim) {
    const real = AgentSessionRecoveryCapsule.prototype.reclaimResumes
    vi.spyOn(AgentSessionRecoveryCapsule.prototype, 'reclaimResumes')
      .mockRejectedValueOnce(new Error('busy'))
      .mockImplementation(function (this: AgentSessionRecoveryCapsule, ...args) {
        return real.apply(this, args)
      })
  }
  const answer = await rig.host.restartResume.continueAfterRestart(
    undefined,
    'trusted-local:launch-continuation',
    undefined,
    { automatic: true }
  )
  expect(answer.resumed.map((outcome) => outcome.sessionId)).toEqual([offers[0]?.sessionId])
}

it('takes a chat whose only offer a gone run left reserved', async () => {
  await abandonedLaunch(false)
})

it('still takes it when the first reclaim on the launch path fails', async () => {
  await abandonedLaunch(true)
})
