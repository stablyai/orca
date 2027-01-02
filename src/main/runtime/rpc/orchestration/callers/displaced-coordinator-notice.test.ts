import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  ADDRESS_X,
  ADDRESS_Y,
  createSessionCallerHarness,
  idOf,
  orchestrationRequest,
  resultOf,
  SESSION_X,
  SESSION_Y,
  WORKER_HANDLE,
  type SessionCallerHarness
} from './session.test-fixture'

const RUN_COORDINATOR_NOTICE_SENDER = 'orca:orchestration'
const RUN_COORDINATOR_DISPLACED_NOTICE_ID_PREFIX = 'msg_run_displaced_'

const hostRef = vi.hoisted((): { current: unknown } => ({ current: null }))
vi.mock(
  '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry',
  () => ({
    getStructuredAgentSessionHost: () => hostRef.current,
    onStructuredAgentSessionHostChanged: () => () => {}
  })
)

type TerminalVerdict =
  | { status: 'live'; ptyIds: string[] }
  | { status: 'exited' }
  | { status: 'unverifiable'; reason: string }

const TERM_A = 'term_coord_a'
const PANE_A = 'tab_a:11111111-1111-4111-8111-111111111111'
const TERM_B = 'term_coord_b'
const PANE_B = 'tab_b:22222222-2222-4222-8222-222222222222'
const TERM_C = 'term_coord_c'
const PANE_C = 'tab_c:33333333-3333-4333-8333-333333333333'

function readMessageList(value: unknown): { id: string; body: string; payload?: string }[] {
  if (!Array.isArray(value)) {
    throw new Error(`expected message array, got ${JSON.stringify(value)}`)
  }
  return value.map((entry) => {
    if (
      typeof entry !== 'object' ||
      entry === null ||
      !('id' in entry) ||
      typeof entry.id !== 'string' ||
      !('body' in entry) ||
      typeof entry.body !== 'string'
    ) {
      throw new Error(`expected message record, got ${JSON.stringify(entry)}`)
    }
    const payload =
      'payload' in entry && typeof entry.payload === 'string' ? entry.payload : undefined
    return { id: entry.id, body: entry.body, ...(payload !== undefined ? { payload } : {}) }
  })
}

function readErrorCode(response: unknown): string | undefined {
  if (typeof response !== 'object' || response === null || !('error' in response)) {
    return undefined
  }
  const { error } = response
  return typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    typeof error.code === 'string'
    ? error.code
    : undefined
}

function readGeneration(run: unknown): number | undefined {
  return typeof run === 'object' &&
    run !== null &&
    'consumer_generation' in run &&
    typeof run.consumer_generation === 'number'
    ? run.consumer_generation
    : undefined
}

function registerTerminals(
  harness: SessionCallerHarness,
  panes: Record<string, string>
): Map<string, TerminalVerdict> {
  const verdicts = new Map<string, TerminalVerdict>(
    Object.keys(panes).map((handle) => [handle, { status: 'live', ptyIds: [handle] }])
  )
  vi.spyOn(harness.runtime.parts.records, 'getTerminalPaneKey').mockImplementation(
    (handle) => panes[handle] ?? null
  )
  vi.spyOn(harness.runtime.parts.records, 'getLiveTerminalPaneKey').mockImplementation((handle) =>
    verdicts.get(handle)?.status === 'live' ? (panes[handle] ?? null) : null
  )
  vi.spyOn(harness.runtime.parts.registry, 'getTerminalLivenessVerdict').mockImplementation(
    (handle) => verdicts.get(handle) ?? null
  )
  return verdicts
}

describe('displaced coordinator passive notification on orchestration.runUse', () => {
  let harness: SessionCallerHarness

  beforeEach(() => {
    harness = createSessionCallerHarness(hostRef)
  })

  afterEach(() => {
    harness.close()
    vi.restoreAllMocks()
  })

  it('notifies a live structured chat passively without push eligibility, reply hint, objective leakage, or misrouting worker mail', async () => {
    const secretObjective = 'Secret objective text that must not leak into system notice'

    const runId = idOf(
      resultOf(
        await harness.dispatch(
          orchestrationRequest(
            'orchestration.runCreate',
            { objective: secretObjective },
            { sessionId: SESSION_X }
          )
        )
      ).run
    )
    const selfRebind = resultOf(
      await harness.dispatch(
        orchestrationRequest('orchestration.runUse', { id: runId }, { sessionId: SESSION_X })
      )
    )
    expect(selfRebind.previousCoordinator).toBeUndefined()
    expect(harness.db.inbox.getUnreadMessages(ADDRESS_X)).toHaveLength(0)

    const takeover = resultOf(
      await harness.dispatch(
        orchestrationRequest('orchestration.runUse', { id: runId }, { sessionId: SESSION_Y })
      )
    )
    expect(takeover.previousCoordinator).toEqual({
      address: ADDRESS_X,
      consumerGeneration: 1,
      liveness: 'live'
    })

    const noticeId = `${RUN_COORDINATOR_DISPLACED_NOTICE_ID_PREFIX}${runId}_g2`
    const storedNotice = harness.db.inbox.getMessageById(noticeId)
    expect(storedNotice).toMatchObject({
      id: noticeId,
      from_handle: RUN_COORDINATOR_NOTICE_SENDER,
      to_handle: ADDRESS_X,
      run_id: 'run_unbound',
      type: 'status',
      read: 0
    })
    expect(storedNotice?.delivered_at).not.toBeNull()
    expect(JSON.parse(storedNotice?.payload ?? '{}')).toEqual({
      kind: 'run_coordinator_displaced',
      runId,
      previousConsumerGeneration: 1,
      consumerGeneration: 2,
      newCoordinator: ADDRESS_Y
    })
    expect(storedNotice?.body).toContain(ADDRESS_Y)
    expect(storedNotice?.body).toContain(runId)
    expect(storedNotice?.body).not.toContain(secretObjective)
    expect(storedNotice?.body).not.toContain('You no longer coordinate')

    // Stays passive across recovery while ordinary delivered mail still recovers to undelivered.
    const ordinaryDirect = harness.db.messages.insertMessage({
      from: ADDRESS_Y,
      to: ADDRESS_X,
      type: 'status',
      subject: 'Ordinary direct mail',
      body: 'Delivered once then recovered'
    })
    harness.db.inbox.markAsDelivered([ordinaryDirect.id], ADDRESS_X)
    harness.db.inbox.markUnheldAsUndelivered([noticeId, ordinaryDirect.id])
    expect(harness.db.inbox.getMessageById(noticeId)?.delivered_at).not.toBeNull()
    expect(harness.db.inbox.getMessageById(ordinaryDirect.id)?.delivered_at).toBeNull()
    expect(harness.db.inbox.getUndeliveredUnreadMessages(ADDRESS_X).map((m) => m.id)).toEqual([
      ordinaryDirect.id
    ])
    harness.db.inbox.markAsRead([ordinaryDirect.id], { kind: 'session', sessionId: SESSION_X })
    expect(harness.db.inbox.getUndeliveredUnreadMailboxHandles()).not.toContain(ADDRESS_X)

    expect(() =>
      harness.db.messages.insertMessage({
        from: RUN_COORDINATOR_NOTICE_SENDER,
        to: ADDRESS_X,
        type: 'status',
        subject: 'Spoofed'
      })
    ).toThrow(/Orca's own sender/)

    // Idempotent rebind by B creates no duplicate notice.
    await harness.dispatch(
      orchestrationRequest('orchestration.runUse', { id: runId }, { sessionId: SESSION_Y })
    )
    expect(harness.db.inbox.getUnreadMessages(ADDRESS_X)).toHaveLength(1)

    // Worker mail inside the Run still routes to B; direct mail from B still reaches A.
    const workerSend = resultOf(
      await harness.dispatch(
        orchestrationRequest('orchestration.send', {
          from: WORKER_HANDLE,
          to: ADDRESS_X,
          run: runId,
          type: 'status',
          subject: 'Worker update',
          body: 'Still belongs to the Run'
        })
      )
    )
    expect(harness.db.inbox.getMessageById(idOf(workerSend.message))?.to_handle).toBe(
      `run:${runId}`
    )
    expect(
      resultOf(
        await harness.dispatch(
          orchestrationRequest('orchestration.check', {}, { sessionId: SESSION_Y })
        )
      ).count
    ).toBe(1)

    const directSend = resultOf(
      await harness.dispatch(
        orchestrationRequest(
          'orchestration.send',
          { to: ADDRESS_X, type: 'status', subject: 'Handoff context', body: 'Taking over now' },
          { sessionId: SESSION_Y }
        )
      )
    )
    expect(harness.db.inbox.getMessageById(idOf(directSend.message))?.to_handle).toBe(ADDRESS_X)

    const checkA = resultOf(
      await harness.dispatch(
        orchestrationRequest('orchestration.check', { format: true }, { sessionId: SESSION_X })
      )
    )
    expect(checkA.count).toBe(2)
    expect(readMessageList(checkA.messages)[0]?.id).toBe(noticeId)
    expect(typeof checkA.formatted).toBe('string')
    const [noticeBanner] = String(checkA.formatted).split('\n\n')
    expect(noticeBanner).not.toContain('[Reply:')
  })

  it('handles terminal A -> B -> A, A -> B -> C, rebinding another Run, and deterministic check --wait fencing', async () => {
    registerTerminals(harness, { [TERM_A]: PANE_A, [TERM_B]: PANE_B, [TERM_C]: PANE_C })

    const run1 = idOf(
      resultOf(
        await harness.dispatch(
          orchestrationRequest('orchestration.runCreate', { from: TERM_A, objective: 'Run 1' })
        )
      ).run
    )

    // A -> B (gen 2), then B -> A (gen 3): A reads its gen-2 notice after regaining Run 1.
    await harness.dispatch(orchestrationRequest('orchestration.runUse', { id: run1, from: TERM_B }))
    await harness.dispatch(orchestrationRequest('orchestration.runUse', { id: run1, from: TERM_A }))
    const checkAAfterRegain = resultOf(
      await harness.dispatch(orchestrationRequest('orchestration.check', { terminal: TERM_A }))
    )
    const regainedMessages = readMessageList(checkAAfterRegain.messages)
    expect(regainedMessages.map((m) => m.id)).toEqual([
      `${RUN_COORDINATOR_DISPLACED_NOTICE_ID_PREFIX}${run1}_g2`
    ])
    expect(JSON.parse(regainedMessages[0]?.payload ?? '{}')).toEqual({
      kind: 'run_coordinator_displaced',
      runId: run1,
      previousConsumerGeneration: 1,
      consumerGeneration: 2,
      newCoordinator: TERM_B
    })
    expect(regainedMessages[0]?.body).toContain(TERM_B)
    expect(regainedMessages[0]?.body).not.toContain('You no longer coordinate')
    expect(harness.db.inbox.getUnreadMessages(TERM_B).map((m) => m.id)).toEqual([
      `${RUN_COORDINATOR_DISPLACED_NOTICE_ID_PREFIX}${run1}_g3`
    ])

    // A -> B -> C (gen 4, gen 5); displaced A binds Run 2 and still reads its gen-4 notice via withOwnDirectMail.
    await harness.dispatch(orchestrationRequest('orchestration.runUse', { id: run1, from: TERM_B }))
    await harness.dispatch(orchestrationRequest('orchestration.runUse', { id: run1, from: TERM_C }))
    await harness.dispatch(
      orchestrationRequest('orchestration.runCreate', { from: TERM_A, objective: 'Run 2' })
    )
    const checkAOnRun2 = resultOf(
      await harness.dispatch(orchestrationRequest('orchestration.check', { terminal: TERM_A }))
    )
    expect(readMessageList(checkAOnRun2.messages).map((m) => m.id)).toEqual([
      `${RUN_COORDINATOR_DISPLACED_NOTICE_ID_PREFIX}${run1}_g4`
    ])

    // Deterministic waiter synchronization: take over Run 1 as soon as C registers its Run waiter.
    const waiterRegistered = Promise.withResolvers<void>()
    const originalWaitForMessage = harness.runtime.waitForMessage.bind(harness.runtime)
    vi.spyOn(harness.runtime, 'waitForMessage').mockImplementation((mailbox, options) => {
      if (mailbox === `run:${run1}`) {
        waiterRegistered.resolve()
      }
      return originalWaitForMessage(mailbox, options)
    })
    const waitingC = harness.dispatch(
      orchestrationRequest('orchestration.check', {
        terminal: TERM_C,
        wait: true,
        timeoutMs: 5_000
      })
    )
    await waiterRegistered.promise
    await harness.dispatch(orchestrationRequest('orchestration.runUse', { id: run1, from: TERM_A }))
    const waitResultC = await waitingC
    expect(waitResultC.ok).toBe(false)
    expect(readErrorCode(waitResultC)).toBe('consumer_fenced')
    expect(harness.db.inbox.getUnreadMessages(TERM_C).map((m) => m.id)).toEqual([
      `${RUN_COORDINATOR_DISPLACED_NOTICE_ID_PREFIX}${run1}_g6`
    ])
  })

  it('skips exited/unverifiable coordinators, leaves inboxes unchanged on failed takeover, and keeps committed run-use if notice insert throws', async () => {
    const verdicts = registerTerminals(harness, { [TERM_A]: PANE_A, [TERM_B]: PANE_B })

    for (const [status, verdict] of [
      ['exited', { status: 'exited' } as const],
      ['unverifiable', { status: 'unverifiable', reason: 'test_unverifiable' } as const]
    ] as const) {
      verdicts.set(TERM_A, { status: 'live', ptyIds: [TERM_A] })
      const runId = idOf(
        resultOf(
          await harness.dispatch(
            orchestrationRequest('orchestration.runCreate', {
              from: TERM_A,
              objective: `${status} test`
            })
          )
        ).run
      )
      verdicts.set(TERM_A, verdict)
      const takeover = resultOf(
        await harness.dispatch(
          orchestrationRequest('orchestration.runUse', { id: runId, from: TERM_B })
        )
      )
      expect(takeover.previousCoordinator).toMatchObject({ liveness: status })
      expect(harness.db.inbox.getUnreadMessages(TERM_A)).toHaveLength(0)
    }

    const failed = await harness.dispatch(
      orchestrationRequest('orchestration.runUse', { id: 'run_does_not_exist', from: TERM_B })
    )
    expect(failed.ok).toBe(false)
    expect(harness.db.inbox.getUnreadMessages(TERM_A)).toHaveLength(0)
    expect(harness.db.inbox.getUnreadMessages(TERM_B)).toHaveLength(0)

    verdicts.set(TERM_A, { status: 'live', ptyIds: [TERM_A] })
    const runBestEffort = idOf(
      resultOf(
        await harness.dispatch(
          orchestrationRequest('orchestration.runCreate', {
            from: TERM_A,
            objective: 'Best effort notice'
          })
        )
      ).run
    )
    // Simulate a notice insertion failure and verify run-use stays committed.
    let noticeInsertAttempts = 0
    const originalInsert = harness.db.messages.insertMessage.bind(harness.db.messages)
    vi.spyOn(harness.db.messages, 'insertMessage').mockImplementation((msg) => {
      if (msg.from === RUN_COORDINATOR_NOTICE_SENDER) {
        noticeInsertAttempts += 1
        if (noticeInsertAttempts === 1) {
          throw new Error('simulated notice write failure')
        }
      }
      return originalInsert(msg)
    })
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const bestEffort = resultOf(
      await harness.dispatch(
        orchestrationRequest('orchestration.runUse', { id: runBestEffort, from: TERM_B })
      )
    )
    expect(noticeInsertAttempts).toBe(1)
    expect(readGeneration(bestEffort.run)).toBe(2)
    expect(bestEffort.previousCoordinator).toMatchObject({ address: TERM_A, liveness: 'live' })
    expect(harness.db.runs.getRun(runBestEffort)?.coordinator_handle).toBe(TERM_B)
    expect(harness.db.inbox.getUnreadMessages(TERM_A)).toHaveLength(0)

    // Subsequent live takeover (B -> A, gen 3) succeeds and delivers its passive notice cleanly.
    await harness.dispatch(
      orchestrationRequest('orchestration.runUse', { id: runBestEffort, from: TERM_A })
    )
    expect(noticeInsertAttempts).toBe(2)
    expect(harness.db.inbox.getUnreadMessages(TERM_B).map((m) => m.id)).toEqual([
      `${RUN_COORDINATOR_DISPLACED_NOTICE_ID_PREFIX}${runBestEffort}_g3`
    ])
  })
})
