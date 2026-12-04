import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { refuseUnclassified } from '../../../../../shared/agent-session/failures/agent-session-wire-refusals'
import { testOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { OrchestrationDb } from '../../db/orchestration-db'
import { setStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { StructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { createRuntimeRestoredMailRedrive } from './restored-mail-redrive'
import { OrchestrationMailboxNotificationCoordinator } from './mailbox-notification-coordinator'
import { OrchestrationStructuredMailboxPointerDelivery } from '../structured-pointer/structured-mailbox-pointer-delivery'
import { createStructuredMailboxPointerHost } from '../structured-pointer/structured-mailbox-pointer-host'
import type { OrchestrationMailboxOwner } from '../routing/mailbox-owner'
import type { OrchestrationMailboxPointerDelivery } from '../terminal-pointer/mailbox-pointer-delivery'
import { OrcaRuntimeWithGetPtyRecordForPaneKey } from '../routing/terminal-pane-mail-routing'
import { STRUCTURED_MAIL_COALESCE_MS } from '../structured-mail/structured-mail-coalesce'
import { mintAgentSessionOperationId } from '../structured-pointer/structured-pointer-operation-id'

const SESSION = testOrcaSessionId('00000000-0000-4000-8000-000000000099')
const MAILBOX = `orca_session_id:${SESSION}`

type HostState = {
  /** Mirrors structured-agent-session-conversation-reads.ts: startFlights.has(id) || child != null */
  startFlight: boolean
  childPhase: 'starting' | 'ready' | null
  targetUnresolved?: boolean
  refuseNextSend?: boolean
  beforeAdmission?: () => void
  lease: {
    ownerProcess: number | null
    claimStatus: 'live' | 'released' | 'stale'
    unreconciled: boolean
    handoffStage: string | null
  } | null
}

function makeRig(state: HostState) {
  const db = new OrchestrationDb(':memory:')
  const admittedOperations: string[] = []
  let journalObserver:
    | Parameters<StructuredAgentSessionHost['observeConversationPublications']>[1]
    | undefined

  const agentStarting = () => state.startFlight || state.childPhase === 'starting'
  const agentRunning = () => state.startFlight || state.childPhase !== null

  const fakeHost = {
    agentRunning: (id: string) => (id === SESSION ? agentRunning() : false),
    reads: {
      agentStarting: (id: string) => (id === SESSION ? agentStarting() : false),
      agentReady: (id: string) => id === SESSION && state.childPhase === 'ready'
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
        getConversation: (id: string) =>
          id === SESSION
            ? { currentFence: 1, sessionId: SESSION, location: { executionHostId: 'local' } }
            : undefined,
        listConversations: () => []
      }
    },
    observeConversationPublications: (
      _id: string,
      observer: NonNullable<typeof journalObserver>
    ) => {
      journalObserver = observer
      observer.next({ kind: 'reset', source: {}, journal: null })
      return () => {
        journalObserver = undefined
      }
    },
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
        envelope: { clientOperationId: string }
        beforeRun?: () => void | Promise<void>
        admitting?: () => void
      }
    ) => {
      await params.beforeRun?.()
      if (state.refuseNextSend) {
        state.refuseNextSend = false
        return {
          ok: false as const,
          refusal: refuseUnclassified('agent_session_operation_capacity', 'Try again shortly')
        }
      }
      state.beforeAdmission?.()
      params.admitting?.()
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
      handle === MAILBOX && !state.targetUnresolved
        ? { sessionId: SESSION, dispatchId: null }
        : null,
    mailboxEnded: () => false,
    unresolvedCustody: () => (state.targetUnresolved ? 'unverifiable' : 'elsewhere'),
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
    structuredPointerDelivery,
    coordinator,
    redrive,
    admittedOperations,
    publishJournalReset: () => journalObserver?.next({ kind: 'reset', source: {}, journal: null })
  }
}

function putMail(db: OrchestrationDb, type: 'status' | 'worker_done') {
  return db.insertMessage({
    from: 'orca_session_id:sender',
    to: MAILBOX,
    subject: 'worker mail',
    body: 'worker mail',
    type
  })
}

function runtimeStatusEdge(rig: ReturnType<typeof makeRig>) {
  // Exercise the real mailbox discovery and delivery owners through the status callback.
  const runtime: Pick<OrcaRuntimeWithGetPtyRecordForPaneKey, 'onStructuredSessionStatusForMail'> =
    Object.assign(Object.create(OrcaRuntimeWithGetPtyRecordForPaneKey.prototype), {
      orchestrationMailboxNotifications: rig.coordinator,
      orchestrationStructuredMailboxPointerDelivery: rig.structuredPointerDelivery,
      chatWorkerModelWaitWatch: { observe: () => {} },
      deliverPendingMessagesForHandle: (handle: string) => rig.coordinator.deliverForHandle(handle),
      getExistingOrchestrationDb: () => rig.db
    })
  return runtime.onStructuredSessionStatusForMail.bind(runtime)
}

describe('structured mail after restart', () => {
  let rig: ReturnType<typeof makeRig>

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  })

  afterEach(() => {
    rig?.redrive.stop()
    rig?.db.close()
    setStructuredAgentSessionHost(null)
    vi.useRealTimers()
  })

  it('keeps a saved card unread when resending would start a stopped agent', async () => {
    rig = makeRig({ startFlight: false, childPhase: null, lease: null })
    const message = putMail(rig.db, 'worker_done')
    const mintedAt = Date.now()
    rig.db.reserveStructuredMailSend(
      {
        mailbox_handle: MAILBOX,
        message_id: message.id,
        session_id: SESSION,
        operation_id: mintAgentSessionOperationId(mintedAt),
        minted_at_ms: mintedAt
      },
      undefined,
      false
    )

    await rig.coordinator.deliverRestoredForHandle(MAILBOX)

    expect(rig.admittedOperations).toEqual([])
    expect(rig.db.getMessageById(message.id)?.read).toBe(0)
  })

  it('sends fresh FYIs within their coalescing window when recovery was also offering FYIs', async () => {
    const state: HostState = { startFlight: false, childPhase: 'ready', lease: null }
    rig = makeRig(state)
    putMail(rig.db, 'status')
    await rig.coordinator.deliverRestoredForHandle(MAILBOX)

    const fresh = putMail(rig.db, 'status')
    rig.coordinator.deliverForHandle(MAILBOX)
    await rig.structuredPointerDelivery.afterPass(MAILBOX, async () => {})
    state.childPhase = null
    await vi.advanceTimersByTimeAsync(STRUCTURED_MAIL_COALESCE_MS)
    await rig.structuredPointerDelivery.afterPass(MAILBOX, async () => {})

    expect(rig.db.getMessageById(fresh.id)?.delivered_at).toBeTruthy()
  })

  it('refuses restored mail if the provider stops before the journal admits it', async () => {
    const state: HostState = {
      startFlight: false,
      childPhase: 'ready',
      lease: null,
      beforeAdmission: () => {
        state.childPhase = null
      }
    }
    rig = makeRig(state)
    const message = putMail(rig.db, 'worker_done')
    await rig.coordinator.deliverRestoredForHandle(MAILBOX)

    expect(rig.admittedOperations).toEqual([])
    expect(rig.db.getMessageById(message.id)?.read).toBe(0)
  })

  it('delivers refused fresh mail on a journal edge while the agent is stopped', async () => {
    const state: HostState = {
      startFlight: false,
      childPhase: null,
      lease: null,
      refuseNextSend: true
    }
    rig = makeRig(state)
    const message = putMail(rig.db, 'worker_done')
    rig.coordinator.deliverForHandle(MAILBOX)
    await rig.structuredPointerDelivery.afterPass(MAILBOX, async () => {})
    expect(state.refuseNextSend).toBe(false)
    expect(rig.db.getMessageById(message.id)?.delivered_at).toBeNull()

    rig.publishJournalReset()
    await vi.runOnlyPendingTimersAsync()
    await rig.structuredPointerDelivery.afterPass(MAILBOX, async () => {})

    expect(rig.admittedOperations).toHaveLength(1)
    expect(rig.db.getMessageById(message.id)?.delivered_at).toBeTruthy()
  })

  it('keeps unread mail parked on the older idle status retry when the agent is stopped', async () => {
    rig = makeRig({ startFlight: false, childPhase: null, lease: null })
    const message = putMail(rig.db, 'worker_done')
    await rig.coordinator.deliverRestoredForHandle(MAILBOX)
    runtimeStatusEdge(rig)({ sessionId: SESSION, status: 'idle' })
    await rig.structuredPointerDelivery.afterPass(MAILBOX, async () => {})

    expect(rig.admittedOperations).toEqual([])
    expect(rig.db.getMessageById(message.id)?.read).toBe(0)
  })

  it('keeps a fresh FYI eligible through temporary ownership loss', async () => {
    const state: HostState = { startFlight: false, childPhase: null, lease: null }
    rig = makeRig(state)
    const message = putMail(rig.db, 'status')
    rig.coordinator.deliverForHandle(MAILBOX)
    await rig.structuredPointerDelivery.afterPass(MAILBOX, async () => {})
    expect(rig.admittedOperations).toEqual([])

    state.targetUnresolved = true
    await rig.coordinator.deliverRestoredForHandle(MAILBOX)
    await vi.advanceTimersByTimeAsync(STRUCTURED_MAIL_COALESCE_MS)
    expect(rig.admittedOperations).toEqual([])

    state.targetUnresolved = false
    await rig.coordinator.deliverRestoredForHandle(MAILBOX)
    expect(rig.admittedOperations).toHaveLength(1)
    expect(rig.db.getMessageById(message.id)?.delivered_at).toBeTruthy()
  })

  it('offers unread mail after a retained agent reconnects to the new host', async () => {
    const state: HostState = {
      startFlight: false,
      childPhase: null,
      lease: { ownerProcess: 1, claimStatus: 'live', unreconciled: false, handoffStage: null }
    }
    rig = makeRig(state)
    const message = putMail(rig.db, 'worker_done')
    rig.redrive.start([MAILBOX])

    await vi.advanceTimersByTimeAsync(2_000)
    expect(rig.admittedOperations).toEqual([])
    expect(rig.db.getMessageById(message.id)?.read).toBe(0)

    state.childPhase = 'ready'
    await vi.advanceTimersByTimeAsync(10_000)
    await rig.structuredPointerDelivery.afterPass(MAILBOX, async () => {})

    expect(rig.admittedOperations).toHaveLength(1)
  })

  it('delivers restored mail once after a quiet reconnect at 150 seconds', async () => {
    const state: HostState = { startFlight: true, childPhase: 'starting', lease: null }
    rig = makeRig(state)
    const message = putMail(rig.db, 'worker_done')
    rig.redrive.start([MAILBOX])

    await vi.advanceTimersByTimeAsync(150_000)
    expect(rig.admittedOperations).toEqual([])
    state.childPhase = 'ready'

    await vi.advanceTimersByTimeAsync(12_000)
    await rig.structuredPointerDelivery.afterPass(MAILBOX, async () => {})
    expect(rig.db.getMessageById(message.id)?.delivered_at).toBeTruthy()

    await vi.advanceTimersByTimeAsync(438_000)
    expect(rig.admittedOperations).toHaveLength(1)
    expect(rig.redrive.pending).toBe(0)
  })
})
