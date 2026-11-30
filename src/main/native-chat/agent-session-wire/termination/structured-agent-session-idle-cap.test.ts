import { afterEach, describe, expect, it, vi } from 'vitest'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { computeAgentSessionPayloadFingerprint } from '../../../../shared/agent-session/lifecycle/operations/agent-session-mutation-envelope'
import {
  HOST_TEST_NOW,
  hostTestAttachParams,
  hostTestMessage,
  hostTestOperationId
} from '../host/testing/structured-agent-session-host-test-data.test-fixture'
import {
  acceptedDispatch,
  collectSubscriber,
  createRestTestRig,
  REST_TEST_CALLER,
  sweepOnce,
  type RestTestRig
} from '../host/testing/structured-agent-session-rest-test-rig.test-fixture'

let rig: RestTestRig | undefined

afterEach(async () => {
  vi.useRealTimers()
  if (rig) {
    await rig.dispose()
    rig = undefined
  }
})

async function attachIdleSession(
  currentRig: RestTestRig,
  sessionId: string,
  index: number,
  openTab = false
): Promise<number> {
  const attached = await currentRig.host.attach(
    REST_TEST_CALLER,
    hostTestAttachParams(null, {
      envelope: {
        sessionId,
        clientOperationId: hostTestOperationId(),
        expectedRuntimeFence: null,
        payloadFingerprint: '0'.repeat(64)
      },
      providerHandle: {
        kind: 'codex',
        threadId: `019fd532-7c11-7a90-b6de-${String(index).padStart(12, '0')}`
      }
    })
  )
  if (!attached.ok) {
    throw new Error(`attach refused for ${sessionId}: ${attached.refusal.code}`)
  }
  await currentRig.store.setSessionTabVisibility(sessionId, true)
  await vi.waitFor(() => expect(childOf(currentRig, sessionId)?.phase).toBe('ready'))
  if (!openTab) {
    await currentRig.store.setSessionTabVisibility(sessionId, false)
  }
  return attached.fence
}

async function sendMessage(
  currentRig: RestTestRig,
  sessionId: string,
  fence: number,
  text = 'hello'
): Promise<void> {
  const body = hostTestMessage(text)
  const sent = await currentRig.host.send(REST_TEST_CALLER, {
    envelope: {
      sessionId,
      clientOperationId: hostTestOperationId(),
      expectedRuntimeFence: fence,
      payloadFingerprint: computeAgentSessionPayloadFingerprint({
        method: 'agentSession.send',
        sessionId,
        fields: { body }
      })
    },
    body
  })
  if (!sent.ok) {
    throw new Error(`send refused for ${sessionId}: ${sent.refusal.code}`)
  }
}

function childOf(currentRig: RestTestRig, sessionId: string) {
  return currentRig.host.collaboratorsForTests().sessions.get(sessionId)?.child ?? null
}

describe('idle agent cap', () => {
  it('evicts oldest idle unviewed children first down to maxIdleChildren', async () => {
    rig = await createRestTestRig({
      idleSweep: { intervalMs: 3_600_000, maxIdleChildren: 2 }
    })
    for (let i = 1; i <= 5; i += 1) {
      rig.clock.now = HOST_TEST_NOW + i * 1_000
      await attachIdleSession(rig, `session-0${i}`, i)
    }
    // Touch session-01 to promote it to most-recently-active; session-02, 03, 04 become oldest three.
    rig.clock.now = HOST_TEST_NOW + 10_000
    rig.host.collaboratorsForTests().sessions.touch('session-01')

    await sweepOnce(rig.host)

    expect(childOf(rig, 'session-02')).toBeNull()
    expect(childOf(rig, 'session-03')).toBeNull()
    expect(childOf(rig, 'session-04')).toBeNull()
    expect(childOf(rig, 'session-01')).not.toBeNull()
    expect(childOf(rig, 'session-05')).not.toBeNull()
    expect(rig.adapter.closeSession.mock.calls.map((c) => c[0]).sort()).toEqual([
      'session-02',
      'session-03',
      'session-04'
    ])
  })

  it('keeps the agent of a chat shown once whose tab is still open, not of a tab never shown', async () => {
    rig = await createRestTestRig({ idleSweep: { intervalMs: 3_600_000, maxIdleChildren: 1 } })
    for (let i = 1; i <= 3; i += 1) {
      rig.clock.now = HOST_TEST_NOW + i * 1_000
      await attachIdleSession(rig, `session-0${i}`, i, i <= 2)
    }
    await rig.host.subscribe({
      id: 'ui-1',
      sessionId: 'session-01',
      emit: collectSubscriber().emit
    })
    rig.host.unsubscribe('session-01', 'ui-1')

    await sweepOnce(rig.host)

    expect(childOf(rig, 'session-01')).not.toBeNull()
    expect(childOf(rig, 'session-02')).toBeNull()
    expect(childOf(rig, 'session-03')).not.toBeNull()
  })

  it('keeps an agent whose goal starts its next turn, between turns', async () => {
    rig = await createRestTestRig({ idleSweep: { intervalMs: 3_600_000, maxIdleChildren: 0 } })
    for (let i = 1; i <= 2; i += 1) {
      rig.clock.now = HOST_TEST_NOW + i * 1_000
      await attachIdleSession(rig, `session-0${i}`, i)
    }
    const goal = {
      objective: 'ship it',
      status: 'active' as const,
      tokenBudget: null,
      tokensUsed: 0
    }
    await rig.host
      .collaboratorsForTests()
      .sessions.get('session-01')!
      .journal.appendItem(
        { provider: 'orca', clientMessageId: 'goal-1' },
        {
          kind: 'status',
          text: 'Goal set: ship it',
          providerFrame: {
            provider: 'codex',
            kind: 'notification:thread/goal/updated',
            payload: { head: '{}', byteLength: 2, digest: '0', truncated: false }
          },
          threadGoal: {
            state: 'set',
            goal: { ...goal, timeUsedSeconds: 0, createdAt: 1, updatedAt: 1 }
          }
        },
        {
          fence: rig.store.getRecord('session-01')!.lease.runtimeFence,
          turnScope: AGENT_JOURNAL_THREAD_SCOPE
        }
      )

    await sweepOnce(rig.host)

    expect(childOf(rig, 'session-01')).not.toBeNull()
    expect(childOf(rig, 'session-02')).toBeNull()
  })

  it('stops the next oldest when the oldest cannot say it is idle', async () => {
    rig = await createRestTestRig({ idleSweep: { intervalMs: 3_600_000, maxIdleChildren: 1 } })
    for (let i = 1; i <= 3; i += 1) {
      rig.clock.now = HOST_TEST_NOW + i * 1_000
      await attachIdleSession(rig, `session-0${i}`, i)
    }
    rig.adapter.confirmIdle.mockImplementation(async (sessionId) =>
      sessionId === 'session-01' ? 'unknown' : 'idle'
    )

    await sweepOnce(rig.host)

    expect(childOf(rig, 'session-01')).not.toBeNull()
    expect(childOf(rig, 'session-02')).toBeNull()
    expect(childOf(rig, 'session-03')).not.toBeNull()
    expect(rig.adapter.confirmIdle.mock.calls.filter(([id]) => id === 'session-01')).toHaveLength(1)
  })

  it('protects viewed sessions and evicts oldest unviewed sessions instead', async () => {
    rig = await createRestTestRig({
      idleSweep: { intervalMs: 3_600_000, maxIdleChildren: 1 }
    })
    for (let i = 1; i <= 4; i += 1) {
      rig.clock.now = HOST_TEST_NOW + i * 1_000
      await attachIdleSession(rig, `viewed-0${i}`, i)
    }
    // Subscribe viewers to the two oldest sessions.
    await rig.host.subscribe({
      id: 'ui-1',
      sessionId: 'viewed-01',
      emit: collectSubscriber().emit
    })
    await rig.host.subscribe({
      id: 'ui-2',
      sessionId: 'viewed-02',
      emit: collectSubscriber().emit
    })

    await sweepOnce(rig.host)

    expect(childOf(rig, 'viewed-01')).not.toBeNull()
    expect(childOf(rig, 'viewed-02')).not.toBeNull()
    expect(childOf(rig, 'viewed-03')).toBeNull()
    expect(childOf(rig, 'viewed-04')).not.toBeNull()
  })

  it('protects sessions owing work across queued/delivering, childWorkOpen, hasOpenDispatch, and providerHoldsDispatch', async () => {
    const openDispatches = new Set<string>(['work-dispatch'])
    const dispatchGate = Promise.withResolvers<ReturnType<typeof acceptedDispatch>>()
    rig = await createRestTestRig({
      idleSweep: { intervalMs: 3_600_000, maxIdleChildren: 1 },
      hasOpenDispatch: (record) => openDispatches.has(record.sessionId)
    })
    rig.adapter.holdsDispatch.mockImplementation((sessionId) => sessionId === 'work-held')
    rig.adapter.dispatch.mockImplementationOnce(() => dispatchGate.promise)

    rig.clock.now = HOST_TEST_NOW + 1_000
    const turnFence = await attachIdleSession(rig, 'work-turn', 1)
    await sendMessage(rig, 'work-turn', turnFence, 'active work')
    await vi.waitFor(() => expect(rig!.adapter.dispatch).toHaveBeenCalledTimes(1))

    rig.clock.now = HOST_TEST_NOW + 2_000
    await attachIdleSession(rig, 'work-dispatch', 2)

    rig.clock.now = HOST_TEST_NOW + 3_000
    await attachIdleSession(rig, 'work-held', 3)

    rig.clock.now = HOST_TEST_NOW + 4_000
    await attachIdleSession(rig, 'work-childwork', 4)
    rig.host.publishChildWorkEvidence('work-childwork', [
      {
        type: 'live',
        observedAt: HOST_TEST_NOW,
        child: {
          handle: { idKind: 'task_id', id: 'bg-1' },
          kind: 'command',
          residency: 'background',
          state: 'working',
          stoppable: true
        }
      }
    ])

    rig.clock.now = HOST_TEST_NOW + 5_000
    await attachIdleSession(rig, 'work-idle-old', 5)
    rig.clock.now = HOST_TEST_NOW + 6_000
    await attachIdleSession(rig, 'work-idle-new', 6)

    await sweepOnce(rig.host)

    expect(childOf(rig, 'work-turn')).not.toBeNull()
    expect(childOf(rig, 'work-dispatch')).not.toBeNull()
    expect(childOf(rig, 'work-held')).not.toBeNull()
    expect(childOf(rig, 'work-childwork')).not.toBeNull()
    expect(childOf(rig, 'work-idle-old')).toBeNull()
    expect(childOf(rig, 'work-idle-new')).not.toBeNull()

    dispatchGate.resolve(acceptedDispatch())
  })

  it('handles confirmIdle busy/unknown and concurrent view/send/Never changes safely', async () => {
    let idleWindow: number | null = 30 * 60_000
    const confirmGates = new Map<string, PromiseWithResolvers<'idle' | 'busy' | 'unknown'>>()
    rig = await createRestTestRig({
      idleSweep: { intervalMs: 3_600_000, idleMs: () => idleWindow, maxIdleChildren: 1 }
    })
    rig.adapter.confirmIdle.mockImplementation((sessionId) => {
      const gate = Promise.withResolvers<'idle' | 'busy' | 'unknown'>()
      confirmGates.set(sessionId, gate)
      return gate.promise
    })

    // Case 1: busy/unknown responses do not evict and busy touches lastActivityAt.
    rig.clock.now = HOST_TEST_NOW + 1_000
    await attachIdleSession(rig, 'confirm-busy', 1)
    rig.clock.now = HOST_TEST_NOW + 2_000
    await attachIdleSession(rig, 'confirm-unknown', 2)
    rig.clock.now = HOST_TEST_NOW + 3_000
    await attachIdleSession(rig, 'confirm-newest', 3)

    const firstSweep = sweepOnce(rig.host)
    await vi.waitFor(() => expect(confirmGates.size).toBe(2))
    rig.clock.now = HOST_TEST_NOW + 5_000
    confirmGates.get('confirm-busy')!.resolve('busy')
    confirmGates.get('confirm-unknown')!.resolve('unknown')
    await firstSweep

    expect(childOf(rig, 'confirm-busy')).not.toBeNull()
    expect(childOf(rig, 'confirm-unknown')).not.toBeNull()
    expect(rig.host.collaboratorsForTests().sessions.lastActivityAt('confirm-busy')).toBe(
      HOST_TEST_NOW + 5_000
    )
    expect(rig.adapter.closeSession).not.toHaveBeenCalled()

    // Case 2: Concurrent subscribe (viewed) & concurrent send during confirmIdle abort eviction.
    confirmGates.clear()
    // Declined agents wait for new activity before the cap asks again.
    rig.clock.now = HOST_TEST_NOW + 6_000
    rig.host.collaboratorsForTests().sessions.touch('confirm-unknown')
    rig.clock.now = HOST_TEST_NOW + 7_000
    rig.host.collaboratorsForTests().sessions.touch('confirm-newest')
    const dispatchGate = Promise.withResolvers<ReturnType<typeof acceptedDispatch>>()
    rig.adapter.dispatch.mockImplementationOnce(() => dispatchGate.promise)
    const secondSweep = sweepOnce(rig.host)
    await vi.waitFor(() => expect(confirmGates.has('confirm-unknown')).toBe(true))
    // User subscribes to confirm-unknown while confirmIdle is in flight, and sends to confirm-newest.
    await rig.host.subscribe({
      id: 'ui-1',
      sessionId: 'confirm-unknown',
      emit: collectSubscriber().emit
    })
    const fenceNewest = rig.store.getRecord('confirm-newest')!.lease.runtimeFence
    await sendMessage(rig, 'confirm-newest', fenceNewest, 'arrived mid-confirmIdle')
    await vi.waitFor(() => expect(rig!.adapter.dispatch).toHaveBeenCalledTimes(1))
    confirmGates.get('confirm-unknown')!.resolve('idle')
    confirmGates.get('confirm-newest')?.resolve('idle')
    await secondSweep

    expect(childOf(rig, 'confirm-unknown')).not.toBeNull()
    expect(childOf(rig, 'confirm-newest')).not.toBeNull()
    expect(rig.adapter.closeSession).not.toHaveBeenCalled()
    dispatchGate.resolve(acceptedDispatch())

    // Case 3: Switching default idleMs to "Never" mid-confirmIdle aborts eviction under serialization.
    await rig.dispose()
    confirmGates.clear()
    idleWindow = 30 * 60_000
    rig = await createRestTestRig({
      idleSweep: { intervalMs: 3_600_000, idleMs: () => idleWindow }
    })
    rig.adapter.confirmIdle.mockImplementation((sessionId) => {
      const gate = Promise.withResolvers<'idle' | 'busy' | 'unknown'>()
      confirmGates.set(sessionId, gate)
      return gate.promise
    })
    for (let i = 1; i <= 13; i += 1) {
      rig.clock.now = HOST_TEST_NOW + i * 1_000
      await attachIdleSession(rig, `never-mid-${String(i).padStart(2, '0')}`, i)
    }
    const thirdSweep = sweepOnce(rig.host)
    await vi.waitFor(() => expect(confirmGates.has('never-mid-01')).toBe(true))
    idleWindow = null
    confirmGates.get('never-mid-01')!.resolve('idle')
    await thirdSweep

    expect(childOf(rig, 'never-mid-01')).not.toBeNull()
    expect(rig.adapter.closeSession).not.toHaveBeenCalled()
  })
})
