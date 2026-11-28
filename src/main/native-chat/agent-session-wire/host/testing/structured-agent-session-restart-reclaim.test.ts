import { afterEach, expect, it, vi } from 'vitest'
import { AGENT_SESSION_RESTART_CONTINUATION_NOTE } from '../../../../../shared/agent-session/lifecycle/stopping/agent-session-restart-continuation'
import { continueStructuredAgentSessionsAtLaunch } from '../../../../runtime/agent-session/lifecycle/structured-agent-session-launch-continuation'
import { AgentSessionRecoveryCapsule } from '../../../../runtime/agent-session/records/agent-session-recovery-capsule'
import { RESTART_CONTINUATION_START_CEILING_MS } from '../../recovery/structured-agent-session-restart-continue-one'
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

it('ends an unanswered launch without cancelling the real host journal delivery', async () => {
  const current = (rig = await createQueuedMessageTestRig({
    recoveryCapsule: true,
    restartable: true
  }))
  await current.workingSend()
  await current.quitRestartHostProcess()
  const [offer] = await current.host.restartResume.list()
  expect(offer).toBeDefined()
  const deadline = new AbortController()
  const timeout = AbortSignal.timeout.bind(AbortSignal)
  const clock = vi
    .spyOn(AbortSignal, 'timeout')
    .mockImplementation((delay) =>
      delay === RESTART_CONTINUATION_START_CEILING_MS ? deadline.signal : timeout(delay)
    )
  try {
    const sessionId = offer!.sessionId
    const answer = current.host.restartResume.continueAfterRestart(
      [sessionId],
      'launch',
      undefined,
      { automatic: true }
    )
    const handedOver = await vi.waitFor(async () => {
      const journal = current.host.collaboratorsForTests().sessions.get(sessionId)?.journal
      const pending = await journal?.reads.pendingSubmissions()
      const handedOver = pending?.find(
        (row) => row.origin === 'host' && row.handedOverAt !== undefined
      )
      expect(handedOver).toBeDefined()
      return handedOver!
    })
    deadline.abort()
    expect((await answer).continued).toMatchObject([{ sessionId, outcome: 'unknown' }])
    const capsule = new AgentSessionRecoveryCapsule(current.root)
    expect(await capsule.listFailed(HOST_TEST_NOW)).toMatchObject([{ outcome: 'unconfirmed' }])
    await current.settleAccepted(handedOver.clientMessageId, 'late')
    expect(await current.host.restartResume.listFailures()).toEqual([])
    await vi.waitFor(async () => {
      const read = await current.host.history({ sessionId, direction: 'tail' })
      if (!read.ok) {
        throw new Error('Reading the real host history failed')
      }
      expect(read.page.items.map(({ body }) => body)).toContainEqual(
        expect.objectContaining({ kind: 'status', text: AGENT_SESSION_RESTART_CONTINUATION_NOTE })
      )
    })
  } finally {
    clock.mockRestore()
  }
})
