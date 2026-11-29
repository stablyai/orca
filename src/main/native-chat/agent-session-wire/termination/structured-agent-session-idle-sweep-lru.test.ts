import { afterEach, describe, expect, it, vi } from 'vitest'
import { computeAgentSessionPayloadFingerprint } from '../../../../shared/agent-session/lifecycle/operations/agent-session-mutation-envelope'
import type { StructuredAgentSessionHostDeps } from '../host/structured-agent-session-host-types'
import { StructuredAgentSessionConversations } from '../host/structured-agent-session-conversations'
import { createStructuredAgentSessionLogger } from '../host/structured-agent-session-logger'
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
import {
  DEFAULT_IDLE_CAP_CHECK_DEBOUNCE_MS,
  StructuredAgentSessionIdleSweep
} from './structured-agent-session-idle-sweep'

let rig: RestTestRig | undefined
let sweep: StructuredAgentSessionIdleSweep | undefined

afterEach(async () => {
  sweep?.dispose()
  sweep = undefined
  vi.useRealTimers()
  if (rig) {
    await rig.dispose()
    rig = undefined
  }
})

async function attachIdleSession(
  currentRig: RestTestRig,
  sessionId: string,
  index: number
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

describe('StructuredAgentSessionIdleSweep LRU cap', () => {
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

  it('protects activeTurn and actionablePrompt journal states from LRU eviction', async () => {
    let now = HOST_TEST_NOW
    const stopped: string[] = []
    const workBySession = new Map<string, { activeTurn: boolean; actionablePrompt: boolean }>([
      ['s-active-turn', { activeTurn: true, actionablePrompt: false }],
      ['s-prompt', { activeTurn: false, actionablePrompt: true }],
      ['s-idle-old', { activeTurn: false, actionablePrompt: false }],
      ['s-idle-new', { activeTurn: false, actionablePrompt: false }]
    ])
    const sessions = new StructuredAgentSessionConversations({
      deliver: () => {},
      logger: createStructuredAgentSessionLogger(),
      now: () => now
    })
    const makeSession = (id: string) =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: idle sweep test double implements only journal reads/observers and child.
      ({
        journal: {
          observeCommits: () => () => {},
          epochReplacements: { observe: () => () => {} },
          stopMarks: { observeSettleEdges: () => () => {} },
          cursor: () => ({ epoch: 'e', sequence: 0 }),
          readWork: async () =>
            workBySession.get(id) ?? { activeTurn: false, actionablePrompt: false },
          reads: {
            input: async () => ({ submissions: [] }),
            pendingSubmissions: async () => []
          },
          close: async () => {}
        },
        params: {},
        child: { generation: `gen-${id}`, fence: 1, phase: 'ready' }
      }) as unknown as Parameters<typeof sessions.set>[1]

    for (const id of workBySession.keys()) {
      now += 100
      sessions.set(id, makeSession(id))
    }

    sweep = new StructuredAgentSessionIdleSweep({
      sessions,
      serialize: (_id, task) => task(),
      now: () => now,
      isDisposed: () => false,
      deliveryActive: () => false,
      childWorkOpen: () => false,
      hasOpenDispatch: () => false,
      providerHoldsDispatch: () => false,
      confirmIdle: () => undefined,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: store stub provides only idle-sweep read methods.
      store: {
        getConversation: () => null,
        replacedRuntime: () => false
      } as unknown as StructuredAgentSessionHostDeps['store'] & {
        replacedRuntime: (id: string) => boolean
      },
      stopAgent: async (id) => {
        stopped.push(id)
        const s = sessions.get(id)
        if (s) {
          s.child = null
        }
      },
      stopStartingAgent: async () => {},
      startTimed: () => false,
      closeConversation: async (id) => sessions.delete(id),
      logger: createStructuredAgentSessionLogger(),
      maxIdleChildren: 1
    })

    await sweep.tick()

    expect(stopped).toEqual(['s-idle-old'])
    expect(sessions.has('s-active-turn')).toBe(true)
    expect(sessions.has('s-prompt')).toBe(true)
    expect(sessions.has('s-idle-new')).toBe(true)
  })

  it('protects starting children and excludes them from the LRU eviction pool', async () => {
    rig = await createRestTestRig({
      idleSweep: { intervalMs: 3_600_000, maxIdleChildren: 1 }
    })
    const originalAcquire = rig.adapter.acquire.getMockImplementation()!
    rig.adapter.acquire.mockImplementationOnce(rig.heldStart(originalAcquire))

    rig.clock.now = HOST_TEST_NOW + 1_000
    const startingAttach = rig.host.attach(
      REST_TEST_CALLER,
      hostTestAttachParams(null, {
        envelope: {
          sessionId: 'starting-01',
          clientOperationId: hostTestOperationId(),
          expectedRuntimeFence: null,
          payloadFingerprint: '0'.repeat(64)
        },
        providerHandle: { kind: 'codex', threadId: '019fd532-7c11-7a90-b6de-000000000001' }
      })
    )
    await vi.waitFor(() => expect(childOf(rig!, 'starting-01')?.phase).toBe('starting'))

    rig.clock.now = HOST_TEST_NOW + 2_000
    await attachIdleSession(rig, 'ready-01', 2)
    rig.clock.now = HOST_TEST_NOW + 3_000
    await attachIdleSession(rig, 'ready-02', 3)

    await sweepOnce(rig.host)

    expect(childOf(rig, 'starting-01')?.phase).toBe('starting')
    expect(childOf(rig, 'ready-01')).toBeNull()
    expect(childOf(rig, 'ready-02')).not.toBeNull()

    await rig.proveStart({
      sessionId: 'starting-01',
      fence: 1,
      acquisitionGeneration: 'generation-1'
    })
    await startingAttach
  })

  it('preserves explicit "Never" (idleMs === null) when maxIdleChildren is not opted into', async () => {
    rig = await createRestTestRig({
      idleSweep: { intervalMs: 3_600_000, idleMs: () => null }
    })
    for (let i = 1; i <= 14; i += 1) {
      rig.clock.now = HOST_TEST_NOW + i * 1_000
      await attachIdleSession(rig, `never-0${i}`, i)
    }

    await sweepOnce(rig.host)

    expect(rig.adapter.closeSession).not.toHaveBeenCalled()
    expect(rig.host.loadedSessionIds()).toHaveLength(14)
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

  it('enforces maxIdleChildren between 5-minute ticks via debounced cap check', async () => {
    vi.useFakeTimers()
    let now = HOST_TEST_NOW
    const stopped: string[] = []
    const sessions = new StructuredAgentSessionConversations({
      deliver: () => {},
      logger: createStructuredAgentSessionLogger(),
      now: () => now
    })
    const makeSession = (id: string) =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: idle sweep test double implements only journal reads/observers and child.
      ({
        journal: {
          observeCommits: () => () => {},
          epochReplacements: { observe: () => () => {} },
          stopMarks: { observeSettleEdges: () => () => {} },
          cursor: () => ({ epoch: 'e', sequence: 0 }),
          readWork: async () => ({ activeTurn: false, actionablePrompt: false }),
          reads: {
            input: async () => ({ submissions: [] }),
            pendingSubmissions: async () => []
          },
          close: async () => {}
        },
        params: {},
        child: { generation: `gen-${id}`, fence: 1, phase: 'ready' }
      }) as unknown as Parameters<typeof sessions.set>[1]

    sweep = new StructuredAgentSessionIdleSweep({
      sessions,
      serialize: (_id, task) => task(),
      now: () => now,
      isDisposed: () => false,
      deliveryActive: () => false,
      childWorkOpen: () => false,
      hasOpenDispatch: () => false,
      providerHoldsDispatch: () => false,
      confirmIdle: () => undefined,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: store stub provides only idle-sweep read methods.
      store: {
        getConversation: () => null,
        replacedRuntime: () => false
      } as unknown as StructuredAgentSessionHostDeps['store'] & {
        replacedRuntime: (id: string) => boolean
      },
      stopAgent: async (id) => {
        stopped.push(id)
        const s = sessions.get(id)
        if (s) {
          s.child = null
        }
      },
      stopStartingAgent: async () => {},
      startTimed: () => false,
      closeConversation: async (id) => sessions.delete(id),
      logger: createStructuredAgentSessionLogger(),
      maxIdleChildren: 2
    })
    sweep.start()

    for (let i = 1; i <= 3; i += 1) {
      now = HOST_TEST_NOW + i * 100
      sessions.set(`bg-${i}`, makeSession(`bg-${i}`))
    }

    expect(stopped).toEqual([])
    await vi.advanceTimersByTimeAsync(DEFAULT_IDLE_CAP_CHECK_DEBOUNCE_MS)
    expect(stopped).toEqual(['bg-1'])
    expect(sessions.has('bg-2')).toBe(true)
    expect(sessions.has('bg-3')).toBe(true)
  })

  it('skips cap timers and full sweeps when excess unviewed children have active sync work', async () => {
    vi.useFakeTimers()
    const now = HOST_TEST_NOW
    let journalWorkReads = 0
    const sessions = new StructuredAgentSessionConversations({
      deliver: () => {},
      logger: createStructuredAgentSessionLogger(),
      now: () => now
    })
    for (let i = 1; i <= 4; i += 1) {
      sessions.set(
        `busy-${i}`,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double counts journal work reads only.
        {
          journal: {
            observeCommits: () => () => {},
            epochReplacements: { observe: () => () => {} },
            stopMarks: { observeSettleEdges: () => () => {} },
            cursor: () => ({ epoch: 'e', sequence: 0 }),
            readWork: async () => {
              journalWorkReads += 1
              return { activeTurn: false, actionablePrompt: false }
            },
            reads: { input: async () => ({ submissions: [] }), pendingSubmissions: async () => [] },
            close: async () => {}
          },
          params: {},
          child: { generation: `gen-${i}`, fence: 1, phase: 'ready' }
        } as unknown as Parameters<typeof sessions.set>[1]
      )
    }

    sweep = new StructuredAgentSessionIdleSweep({
      sessions,
      serialize: (_id, task) => task(),
      now: () => now,
      isDisposed: () => false,
      deliveryActive: () => false,
      childWorkOpen: () => true,
      hasOpenDispatch: () => false,
      providerHoldsDispatch: () => false,
      confirmIdle: () => undefined,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: store stub provides only idle-sweep read methods.
      store: {
        getConversation: () => null,
        replacedRuntime: () => false
      } as unknown as StructuredAgentSessionHostDeps['store'] & {
        replacedRuntime: (id: string) => boolean
      },
      stopAgent: async () => {},
      stopStartingAgent: async () => {},
      startTimed: () => false,
      closeConversation: async () => true,
      logger: createStructuredAgentSessionLogger(),
      maxIdleChildren: 2
    })
    sweep.start()

    sessions.touch('busy-1')
    sessions.touch('busy-2')
    await vi.advanceTimersByTimeAsync(DEFAULT_IDLE_CAP_CHECK_DEBOUNCE_MS * 2)

    expect(journalWorkReads).toBe(0)
  })
})
