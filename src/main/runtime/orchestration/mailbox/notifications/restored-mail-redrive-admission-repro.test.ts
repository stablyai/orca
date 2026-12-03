import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { testOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { OrchestrationDb } from '../../db/orchestration-db'
import { setStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { StructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { createRuntimeRestoredMailRedrive, RestoredMailRedrive } from './restored-mail-redrive'
import { OrchestrationMailboxNotificationCoordinator } from './mailbox-notification-coordinator'
import { OrchestrationStructuredMailboxPointerDelivery } from '../structured-pointer/structured-mailbox-pointer-delivery'
import { createStructuredMailboxPointerHost } from '../structured-pointer/structured-mailbox-pointer-host'
import type { OrchestrationMailboxOwner } from '../routing/mailbox-owner'
import type { OrchestrationMailboxPointerDelivery } from '../terminal-pointer/mailbox-pointer-delivery'

const SESSION = testOrcaSessionId('00000000-0000-4000-8000-000000000099')
const MAILBOX = `orca_session_id:${SESSION}`

type HostState = {
  /** Mirrors structured-agent-session-conversation-reads.ts: startFlights.has(id) || child != null */
  startFlight: boolean
  childPhase: 'starting' | 'ready' | null
  lease: {
    ownerProcess: number | null
    claimStatus: 'live' | 'released' | 'stale'
    unreconciled: boolean
    handoffStage: string | null
  } | null
  beforeSendHook?: () => Promise<void>
}

function makeRig(state: HostState) {
  const db = new OrchestrationDb(':memory:')
  const admittedOperations: string[] = []
  let beforeRunRefusals = 0

  const agentStarting = () => state.startFlight || state.childPhase === 'starting'
  const agentRunning = () => state.startFlight || state.childPhase !== null

  const fakeHost = {
    agentRunning: (id: string) => (id === SESSION ? agentRunning() : false),
    reads: {
      agentStarting: (id: string) => (id === SESSION ? agentStarting() : false)
    },
    deps: {
      store: {
        getRecord: (id: string) =>
          id === SESSION
            ? {
                sessionId: SESSION,
                provider: 'codex',
                lease: state.lease ?? {
                  ownerProcess: null,
                  claimStatus: 'released',
                  unreconciled: false,
                  handoffStage: null
                }
              }
            : undefined,
        getConversation: (id: string) => (id === SESSION ? { currentFence: 1 } : undefined)
      }
    },
    observeConversationPublications: () => () => {},
    currentWorkAtRest: async () => ({
      activeTurnId: () => null,
      hasActionablePrompt: () => false
    }),
    mailObservation: async () => ({
      epoch: 'epoch-1',
      state: { kind: 'absent' as const },
      body: null,
      withdrawal: 'unknown' as const
    }),
    sendAnswer: async () => ({ kind: 'absent' as const }),
    wakeQueuedMessages: () => {},
    send: async (
      _caller: unknown,
      params: { envelope: { clientOperationId: string }; beforeRun?: () => void | Promise<void> }
    ) => {
      if (state.beforeSendHook) {
        await state.beforeSendHook()
      }
      try {
        await params.beforeRun?.()
      } catch (error) {
        beforeRunRefusals += 1
        throw error
      }
      admittedOperations.push(params.envelope.clientOperationId)
      return {
        ok: true as const,
        value: {
          clientMessageId: params.envelope.clientOperationId,
          submission: { dispatchState: 'accepted' as const }
        }
      }
    },
    waitForSendSettlement: async () => undefined
  }

  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test boundary for StructuredAgentSessionHost.
  setStructuredAgentSessionHost(fakeHost as unknown as StructuredAgentSessionHost)

  const structuredPointerDelivery = new OrchestrationStructuredMailboxPointerDelivery({
    getDb: () => db,
    getMessageWaiters: () => undefined,
    resolveStructuredTarget: (handle) =>
      handle === MAILBOX ? { sessionId: SESSION, dispatchId: null } : null,
    mailboxEnded: () => false,
    unresolvedCustody: () => 'elsewhere',
    getCliCommand: () => 'orca',
    senderSnapshot: () => ({ name: 'coordinator', agent: null }),
    host: createStructuredMailboxPointerHost()
  })

  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: terminal lane is unused in structured mailbox tests.
  const mailboxOwner = {} as unknown as OrchestrationMailboxOwner
  const pty = { deliverForHandle: () => {}, deliver: () => {}, retirePty: () => {} }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: PTY pointer delivery is unused in structured mailbox tests.
  const pointerDelivery = pty as unknown as OrchestrationMailboxPointerDelivery<never>

  let cancelRestoredRedrive = (_handle: string): void => {}
  const coordinator = new OrchestrationMailboxNotificationCoordinator({
    mailboxOwner,
    pointerDelivery,
    structuredPointerDelivery,
    getDb: () => db,
    getTerminalForHandle: () => null,
    getPaneKeyForHandle: () => undefined,
    getMessageWaiters: () => undefined,
    hasTerminalHandle: () => false,
    deliverForHandle: (handle, reservedTypes) =>
      coordinator.deliverForHandle(handle, reservedTypes),
    notifyMessageArrived: () => {},
    resolveMessageWaiters: () => {},
    cancelRestoredRedrive: (handle) => cancelRestoredRedrive(handle)
  })

  const redrive = createRuntimeRestoredMailRedrive({
    hasDb: () => true,
    closedForQuit: () => false,
    resolveTarget: (handle) => (handle === MAILBOX ? { sessionId: SESSION } : null),
    deliver: (handle) => coordinator.deliverRestoredForHandle(handle),
    now: () => Date.now()
  })
  cancelRestoredRedrive = (handle) => redrive.cancel(handle)

  return {
    db,
    coordinator,
    redrive,
    admittedOperations,
    getBeforeRunRefusals: () => beforeRunRefusals
  }
}

async function flushAsync(): Promise<void> {
  for (let i = 0; i < 12; i++) {
    await Promise.resolve()
    await vi.advanceTimersByTimeAsync(0)
  }
}

describe('Suspect 3 (#53794): restored-mail redrive predicate mismatch and sticky restoredMailboxes race', () => {
  beforeEach(() => {
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date']
    })
  })

  afterEach(() => {
    setStructuredAgentSessionHost(null)
    vi.useRealTimers()
  })

  it('3a: delivers restored mail once a starting agent finishes starting instead of dequeuing and dropping it', async () => {
    const state: HostState = {
      startFlight: true,
      childPhase: 'starting',
      lease: null
    }
    const rig = makeRig(state)
    rig.db.insertMessage({
      from: 'orca_session_id:sender',
      to: MAILBOX,
      subject: 'restored-while-starting',
      body: 'please deliver once ready',
      type: 'worker_done'
    })

    rig.redrive.start([MAILBOX])
    // t = 2s: first redrive check fires while the agent is still starting.
    await vi.advanceTimersByTimeAsync(2_000)
    await flushAsync()

    // t = 3s: startup finishes and the agent is now running and ready.
    state.startFlight = false
    state.childPhase = 'ready'

    // Advance past all remaining redrive recheck stages (10s, 30s, 60s).
    await vi.advanceTimersByTimeAsync(120_000)
    await flushAsync()

    rig.redrive.stop()
    rig.db.close()

    expect({
      admittedCount: rig.admittedOperations.length,
      beforeRunRefusals: rig.getBeforeRunRefusals()
    }).toEqual({
      admittedCount: 1,
      beforeRunRefusals: 0
    })
  })

  it('3b: delivers restored mail once a live-lease kept chat attaches instead of dequeuing and dropping it', async () => {
    const state: HostState = {
      startFlight: false,
      childPhase: null,
      lease: {
        ownerProcess: 4242,
        claimStatus: 'live',
        unreconciled: false,
        handoffStage: null
      }
    }
    const rig = makeRig(state)
    rig.db.insertMessage({
      from: 'orca_session_id:sender',
      to: MAILBOX,
      subject: 'restored-live-lease',
      body: 'please deliver when attached',
      type: 'worker_done'
    })

    rig.redrive.start([MAILBOX])
    // t = 2s: lease reconciled as 'live', but the kept chat has not attached into host yet.
    await vi.advanceTimersByTimeAsync(2_000)
    await flushAsync()

    // t = 5s: kept relay attaches and becomes ready.
    state.childPhase = 'ready'

    await vi.advanceTimersByTimeAsync(120_000)
    await flushAsync()

    rig.redrive.stop()
    rig.db.close()

    expect({
      admittedCount: rig.admittedOperations.length,
      beforeRunRefusals: rig.getBeforeRunRefusals()
    }).toEqual({
      admittedCount: 1,
      beforeRunRefusals: 0
    })
  })

  it('3c: queued restored-mail redrive must not re-add handle to restoredMailboxes and refuse fresh mail', async () => {
    let releaseFreshSend = (): void => {}
    const freshSendEntered = new Promise<void>((resolve) => {
      releaseFreshSend = resolve
    })
    let allowFreshSendToContinue = (): void => {}
    const freshSendGate = new Promise<void>((resolve) => {
      allowFreshSendToContinue = resolve
    })
    let pauseNextSend = true

    const state: HostState = {
      startFlight: true,
      childPhase: 'starting',
      lease: null,
      beforeSendHook: async () => {
        if (pauseNextSend) {
          pauseNextSend = false
          releaseFreshSend()
          await freshSendGate
        }
      }
    }
    const rig = makeRig(state)
    rig.db.insertMessage({
      from: 'orca_session_id:sender',
      to: MAILBOX,
      subject: 'fresh-mail-arrived',
      body: 'must wake and deliver even if restored redrive is queued',
      type: 'question'
    })

    // Mailbox is queued in RestoredMailRedrive waiting for the 2s tick.
    rig.redrive.start([MAILBOX])

    // At t = 1s, fresh mail arrives via coordinator.deliverForHandle(MAILBOX), clearing restoredMailboxes.
    await vi.advanceTimersByTimeAsync(1_000)
    rig.coordinator.deliverForHandle(MAILBOX)
    await freshSendEntered

    // At t = 2s, while the fresh mail send is in flight and the agent is starting, RestoredMailRedrive ticks
    // and calls deliverRestoredForHandle(MAILBOX), re-adding MAILBOX to restoredMailboxes.
    await vi.advanceTimersByTimeAsync(1_000)

    // Now the fresh mail's beforeRun executes.
    allowFreshSendToContinue()
    await flushAsync()

    rig.redrive.stop()
    rig.db.close()

    expect({
      admittedCount: rig.admittedOperations.length,
      beforeRunRefusals: rig.getBeforeRunRefusals()
    }).toEqual({
      admittedCount: 1,
      beforeRunRefusals: 0
    })
  })

  it('does not admit or start agents for 100 overdue restored retries after they stop', () => {
    const admitted: string[] = []
    const redrive = new RestoredMailRedrive({
      agent: () => 'none',
      deliver: (handle) => {
        admitted.push(handle)
      },
      stopped: () => false,
      now: () => Date.now()
    })
    redrive.start(Array.from({ length: 100 }, (_, index) => `dispatch:stopped-${index}`))
    for (let step = 0; step < 1_000 && vi.getTimerCount() > 0; step++) {
      vi.advanceTimersToNextTimer()
    }
    expect(admitted).toEqual([])
    expect(redrive.pending).toBe(0)
  })
})
