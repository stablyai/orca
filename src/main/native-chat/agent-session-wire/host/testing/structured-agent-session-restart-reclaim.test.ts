import { afterEach, expect, it, vi } from 'vitest'
import { continueStructuredAgentSessionsAtLaunch } from '../../../../runtime/agent-session/lifecycle/structured-agent-session-launch-continuation'
import { AgentSessionRecoveryCapsule } from '../../../../runtime/agent-session/records/agent-session-recovery-capsule'
import { HOST_TEST_NOW } from './structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'
import { acceptedDispatch } from './structured-agent-session-rest-test-rig.test-fixture'

// A run reserved a chat's restart offer and died before settling it. The next start's automatic
// action must offer it again before reading what to continue, even when nothing else is offered.

let rig: QueuedMessageTestRig | undefined

afterEach(async () => {
  vi.restoreAllMocks()
  await rig?.dispose()
  rig = undefined
})

async function abandonedLaunch(mode: 'none' | 'once' | 'always') {
  let now = HOST_TEST_NOW
  rig = await createQueuedMessageTestRig({
    recoveryCapsule: true,
    restartable: true,
    now: () => now
  })
  await rig.workingSend()
  await rig.host.flushAllStreamedEvents({ trigger: 'quit' })
  const previousRunStart = ++now
  rig.crashRestartHostProcess()
  const offers = await rig.host.restartResume.list()
  expect(offers).toHaveLength(1)
  expect(offers[0]?.recordedAt).toBeLessThan(previousRunStart)
  // The run that just ended reserved it automatically, then died (within the lease).
  const capsule = new AgentSessionRecoveryCapsule(rig.root)
  if (mode !== 'always') {
    expect(await capsule.beginResume(undefined, 'gone-run', now, true)).toHaveLength(1)
  }
  // Replacing the test host does not kill the old host's in-process lease timer.
  await rig.host.collaboratorsForTests().runtimeState.stopLeaseRenewal()
  now += 1
  rig.crashRestartHostProcess()
  if (mode === 'once') {
    const real = AgentSessionRecoveryCapsule.prototype.reclaimResumes
    vi.spyOn(AgentSessionRecoveryCapsule.prototype, 'reclaimResumes')
      .mockRejectedValueOnce(new Error('busy'))
      .mockImplementation(function (this: AgentSessionRecoveryCapsule, ...args) {
        return real.apply(this, args)
      })
  }
  if (mode === 'always') {
    vi.spyOn(AgentSessionRecoveryCapsule.prototype, 'reclaimResumes').mockRejectedValue(
      new Error('busy')
    )
  }
  rig.dispatch.mockImplementationOnce(async () => acceptedDispatch())
  const result = await continueStructuredAgentSessionsAtLaunch({
    restartResume: rig.host.restartResume,
    store: rig.store,
    startedAt: now,
    previousRunStartedAt: async () => previousRunStart,
    resumeWorkOnRestart: () => true
  })
  expect([...result.continued]).toEqual([offers[0]?.sessionId])
}

it('takes a chat whose only offer a gone run left reserved', async () => {
  await abandonedLaunch('none')
})

it('still takes it when the first reclaim on the launch path fails', async () => {
  await abandonedLaunch('once')
})

it('continues a readable pending cut when reclaim fails throughout the launch', async () => {
  await abandonedLaunch('always')
})
