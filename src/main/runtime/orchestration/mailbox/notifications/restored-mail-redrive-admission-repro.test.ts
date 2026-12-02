import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { testOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { OrchestrationDb } from '../../db/orchestration-db'
import { OrcaRuntimeService } from '../../../orca-runtime'
import { setStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { StructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { createRuntimeRestoredMailRedrive } from './restored-mail-redrive'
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
    resolveMessageWaiters: () => {}
  })

  const redrive = createRuntimeRestoredMailRedrive({
    hasDb: () => true,
    closedForQuit: () => false,
    resolveTarget: (handle) => (handle === MAILBOX ? { sessionId: SESSION } : null),
    deliver: (handle) => coordinator.deliverRestoredForHandle(handle),
    now: () => Date.now()
  })

  return {
    db,
    coordinator,
    redrive,
    structuredPointerDelivery,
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

  it('restored FYI burst wait still refuses if the agent stops before the burst timer fires, unless ordinary mail arrives', async () => {
    const state: HostState = {
      startFlight: false,
      childPhase: 'ready',
      lease: null
    }
    const rig = makeRig(state)
    rig.db.insertMessage({
      from: 'orca_session_id:sender',
      to: MAILBOX,
      subject: 'restored-fyi',
      body: 'status update',
      type: 'status'
    })

    // Deliver restored FYI while agent is ready: enters 2s burst wait.
    void rig.coordinator.deliverRestoredForHandle(MAILBOX)
    await flushAsync()
    expect(rig.admittedOperations).toHaveLength(0)

    // Agent stops before the 2s burst timer fires: restored burst must not start a stopped agent.
    state.childPhase = null
    await vi.advanceTimersByTimeAsync(2_000)
    await flushAsync()
    expect(rig.admittedOperations).toHaveLength(0)
    expect(rig.getBeforeRunRefusals()).toBe(1)

    // Now start a second restored FYI burst while ready, then receive a fresh FYI via ordinary delivery
    // before the agent stops: ordinary delivery upgrades the burst so the timer delivers cleanly.
    state.childPhase = 'ready'
    void rig.coordinator.deliverRestoredForHandle(MAILBOX)
    await flushAsync()
    rig.db.insertMessage({
      from: 'orca_session_id:sender',
      to: MAILBOX,
      subject: 'fresh-fyi',
      body: 'new status update',
      type: 'status'
    })
    rig.coordinator.deliverForHandle(MAILBOX)
    await flushAsync()
    state.childPhase = null
    await vi.advanceTimersByTimeAsync(2_000)
    await flushAsync()

    rig.redrive.stop()
    rig.db.close()

    expect({
      admittedCount: rig.admittedOperations.length,
      beforeRunRefusals: rig.getBeforeRunRefusals()
    }).toEqual({
      admittedCount: 1,
      beforeRunRefusals: 1
    })
  })

  it('restart flow: real runtime redrives kept/starting chat once ready, skips stopped chat, and cancels queued redrive on fresh mail', async () => {
    const keptSession = testOrcaSessionId('00000000-0000-4000-8000-000000000101')
    const stoppedSession = testOrcaSessionId('00000000-0000-4000-8000-000000000102')
    const freshSession = testOrcaSessionId('00000000-0000-4000-8000-000000000103')
    const keptMailbox = `orca_session_id:${keptSession}`
    const stoppedMailbox = `orca_session_id:${stoppedSession}`
    const freshMailbox = `orca_session_id:${freshSession}`

    const dir = mkdtempSync(join(tmpdir(), 'orca-restored-mail-restart-'))
    const dbPath = join(dir, 'orchestration.sqlite')

    // Pre-restart: persist unread orchestration mail for all three chats.
    const dbBefore = new OrchestrationDb(dbPath)
    dbBefore.insertMessage({
      from: 'orca_session_id:sender',
      to: keptMailbox,
      subject: 'kept-restored',
      body: 'wait for attach and ready',
      type: 'worker_done'
    })
    dbBefore.insertMessage({
      from: 'orca_session_id:sender',
      to: stoppedMailbox,
      subject: 'stopped-restored',
      body: 'must never wake stopped chat',
      type: 'worker_done'
    })
    dbBefore.insertMessage({
      from: 'orca_session_id:sender',
      to: freshMailbox,
      subject: 'fresh-restored',
      body: 'old restored mail superseded by fresh arrival',
      type: 'worker_done'
    })
    dbBefore.close()

    const states = new Map<string, HostState>([
      [
        keptSession,
        {
          startFlight: false,
          childPhase: null,
          lease: {
            ownerProcess: 4242,
            claimStatus: 'live',
            unreconciled: false,
            handoffStage: null
          }
        }
      ],
      [
        stoppedSession,
        {
          startFlight: false,
          childPhase: null,
          lease: {
            ownerProcess: null,
            claimStatus: 'released',
            unreconciled: false,
            handoffStage: null
          }
        }
      ],
      [
        freshSession,
        {
          startFlight: true,
          childPhase: 'starting',
          lease: null
        }
      ]
    ])

    const probedSessions: string[] = []
    const admittedBySession = new Map<string, number>()
    let beforeRunRefusals = 0

    const recordFor = (id: string) => {
      const s = states.get(id)
      if (!s) {
        return null
      }
      return {
        sessionId: id,
        provider: 'codex',
        currentFence: 1,
        location: { executionHostId: 'local', workspaceId: 'ws-1', wslDistro: null },
        providerHandleChain: [],
        lease: s.lease ?? {
          ownerProcess: null,
          claimStatus: 'released',
          unreconciled: false,
          handoffStage: null
        }
      }
    }

    const fakeHost = {
      agentRunning: (id: string) => {
        probedSessions.push(id)
        const s = states.get(id)
        return s ? s.startFlight || s.childPhase !== null : false
      },
      reads: {
        agentStarting: (id: string) => {
          const s = states.get(id)
          return s ? s.startFlight || s.childPhase === 'starting' : false
        }
      },
      deps: {
        store: {
          getRecord: (id: string) => recordFor(id) ?? undefined,
          getConversation: recordFor,
          listConversations: () => [...states.keys()].flatMap((id) => recordFor(id) ?? []),
          getVisibleSessionTabIndex: () => ({ present: true, sessionIds: [...states.keys()] })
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
        params: {
          envelope: { sessionId: string; clientOperationId: string }
          beforeRun?: () => void | Promise<void>
        }
      ) => {
        try {
          await params.beforeRun?.()
        } catch (error) {
          beforeRunRefusals += 1
          throw error
        }
        const sid = params.envelope.sessionId
        admittedBySession.set(sid, (admittedBySession.get(sid) ?? 0) + 1)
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

    class RestartRuntime extends OrcaRuntimeService {}
    const dbAfter = new OrchestrationDb(dbPath)
    const runtime = new RestartRuntime()

    try {
      // Restart: DB opens before structured chat host installs, so initial repoints (2s) skip chat mail.
      setStructuredAgentSessionHost(null)
      runtime.setOrchestrationDb(dbAfter)
      await vi.advanceTimersByTimeAsync(2_000)
      await flushAsync()

      // Structured chat host installs and schedules restored-mail redrive.
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test boundary for StructuredAgentSessionHost.
      setStructuredAgentSessionHost(fakeHost as unknown as StructuredAgentSessionHost)
      runtime.redriveRestoredStructuredMail()

      // At t = 1s, fresh mail arrives for freshSession while it is still starting:
      // ordinary delivery cancels freshSession's queued redrive and admits the mail.
      await vi.advanceTimersByTimeAsync(1_000)
      dbAfter.insertMessage({
        from: 'orca_session_id:sender',
        to: freshMailbox,
        subject: 'fresh-question',
        body: 'answer now',
        type: 'question'
      })
      runtime.deliverPendingMessagesForHandle(freshMailbox)
      await flushAsync()

      // At t = 2s, first redrive tick fires: kept is unattached live lease ('unknown'),
      // stopped is released ('none'), and fresh was cancelled so it is never probed.
      probedSessions.length = 0
      await vi.advanceTimersByTimeAsync(1_000)
      await flushAsync()
      expect(probedSessions).not.toContain(freshSession)
      expect(admittedBySession.get(keptSession) ?? 0).toBe(0)
      expect(admittedBySession.get(stoppedSession) ?? 0).toBe(0)

      // At t = 5s, kept chat begins reattaching ('starting'): stage 1 at t = 12s still rechecks.
      await vi.advanceTimersByTimeAsync(3_000)
      states.get(keptSession)!.startFlight = true
      states.get(keptSession)!.childPhase = 'starting'
      await vi.advanceTimersByTimeAsync(7_000)
      await flushAsync()
      expect(admittedBySession.get(keptSession) ?? 0).toBe(0)

      // At t = 20s, kept chat finishes attaching ('ready'): stage 2 delivers restored mail cleanly.
      await vi.advanceTimersByTimeAsync(8_000)
      states.get(keptSession)!.startFlight = false
      states.get(keptSession)!.childPhase = 'ready'
      await vi.advanceTimersByTimeAsync(120_000)
      await flushAsync()

      expect({
        keptAdmitted: admittedBySession.get(keptSession) ?? 0,
        stoppedAdmitted: admittedBySession.get(stoppedSession) ?? 0,
        freshAdmitted: admittedBySession.get(freshSession) ?? 0,
        beforeRunRefusals,
        keptDelivered: dbAfter.getAllMessages(keptMailbox).every((m) => m.delivered_at !== null),
        stoppedDelivered: dbAfter
          .getAllMessages(stoppedMailbox)
          .some((m) => m.delivered_at !== null),
        freshDelivered: dbAfter.getAllMessages(freshMailbox).every((m) => m.delivered_at !== null)
      }).toEqual({
        keptAdmitted: 1,
        stoppedAdmitted: 0,
        freshAdmitted: 1,
        beforeRunRefusals: 0,
        keptDelivered: true,
        stoppedDelivered: false,
        freshDelivered: true
      })
    } finally {
      runtime.stopRestoredMailRedrive()
      dbAfter.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('keeps 100 overdue restored retries from starting stopped agents', async () => {
    const state: HostState = { startFlight: false, childPhase: null, lease: null }
    const rig = makeRig(state)
    rig.db.insertMessage({
      from: 'orca_session_id:sender',
      to: MAILBOX,
      subject: 'overdue-restored',
      body: 'must not restart a stopped agent',
      type: 'worker_done'
    })
    await new Promise<void>((resolve) =>
      rig.coordinator.deliverRestoredForHandle(MAILBOX).then(resolve)
    )
    await flushAsync()
    expect(rig.admittedOperations).toHaveLength(0)
    const overdue = (
      rig.structuredPointerDelivery as unknown as {
        overdue: { recheck: (mailbox: string) => void }
      }
    ).overdue
    for (let retry = 0; retry < 100; retry++) {
      overdue.recheck(MAILBOX)
      await flushAsync()
    }
    expect(rig.admittedOperations).toHaveLength(0)
    expect(rig.getBeforeRunRefusals()).toBe(101)
  })
})
