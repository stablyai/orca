import { describe, expect, it, vi } from 'vitest'
import type { AgentSessionIdleConfirmation } from '../providers/structured-agent-session-adapter'
import type { StructuredAgentSessionHostSession } from '../host/structured-agent-session-host-types'
import {
  STRUCTURED_AGENT_SESSION_CLI_UPGRADE_SWEEP_GRACE_MS,
  StructuredAgentSessionIdleSweep
} from './structured-agent-session-idle-sweep'

const SESSION_ID = 'session-1'

function createIdleSweepHarness(
  options: {
    idleMs?: () => number | null
    lastActivityAt?: number
    now?: number
    activeTurn?: boolean
    queuedSubmission?: boolean
    childWorkOpen?: boolean
    deliveryActive?: boolean
    awaitsSchedule?: boolean
    confirmIdle?: () => Promise<AgentSessionIdleConfirmation> | undefined
    isCliBinaryOutdated?: () => Promise<boolean> | boolean
  } = {}
) {
  const now = options.now ?? 100_000
  let lastActivityAt = options.lastActivityAt ?? 0
  let sequence = 1
  const physicalEpoch = 'epoch-1'
  let touched = 0
  const stopped: { evictedBy: string; allowed: boolean }[] = []
  let conversationClosed = false

  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: idle sweep reads only child, operationalRevision, and these journal members.
  const session = {
    child: {
      phase: 'ready' as const,
      fence: 1,
      generation: 'gen-1',
      close: null
    },
    operationalRevision: 0,
    journal: {
      cursor: () => ({ epoch: 'e', sequence }),
      physicalCursor: () => ({ epoch: physicalEpoch, sequence }),
      readWork: async () => ({
        kind: 'child-work' as const,
        working: options.activeTurn === true,
        activeTurn: options.activeTurn === true,
        actionablePrompt: false,
        newestTurnCompletedAt: undefined
      }),
      reads: {
        input: async () => ({
          submissions: options.queuedSubmission
            ? [
                {
                  clientMessageId: 'queued-1',
                  fence: 1,
                  payloadFingerprint: 'fp',
                  dispatchState: 'pending',
                  handoverRecorded: true,
                  providerItemId: null,
                  reason: null,
                  submittedAt: now,
                  resolvedAt: null
                }
              ]
            : []
        }),
        pendingSubmissions: async () => []
      }
    }
  } as unknown as StructuredAgentSessionHostSession

  const map = new Map<string, StructuredAgentSessionHostSession>([[SESSION_ID, session]])
  const sessions = Object.assign(map, {
    lastActivityAt: (id: string) => (id === SESSION_ID ? lastActivityAt : undefined),
    touch: (id: string) => {
      if (id === SESSION_ID) {
        touched += 1
        lastActivityAt = now
      }
    }
  })

  const confirmIdleSpy = vi.fn(() =>
    options.confirmIdle ? options.confirmIdle() : Promise.resolve('idle' as const)
  )
  const outdatedSpy = vi.fn(() => options.isCliBinaryOutdated?.() ?? false)

  const sweep = new StructuredAgentSessionIdleSweep({
    sessions,
    serialize: async (_id, task) => await task(),
    now: () => now,
    isDisposed: () => false,
    deliveryActive: () => options.deliveryActive === true,
    childWorkOpen: () => options.childWorkOpen === true,
    hasOpenDispatch: () => false,
    providerHoldsDispatch: () => false,
    confirmIdle: confirmIdleSpy,
    awaitsSchedule: () => options.awaitsSchedule === true,
    drainProviderEvidence: async () => 'drained',
    store: {
      getConversation: () => null,
      replacedRuntime: () => undefined
    },
    stopAgent: async (_id, evictedBy, onlyIf) => {
      const allowed = !onlyIf || onlyIf()
      stopped.push({ evictedBy, allowed })
      if (allowed) {
        session.child = null
      }
    },
    stopStartingAgent: async () => undefined,
    startTimed: () => false,
    closeConversation: async () => {
      conversationClosed = true
      return true
    },
    logger: { warn: vi.fn(), error: vi.fn() },
    idleMs: options.idleMs ?? (() => null),
    isCliBinaryOutdated: outdatedSpy
  })

  return {
    sweep,
    session,
    confirmIdleSpy,
    outdatedSpy,
    stopped,
    get touched() {
      return touched
    },
    get conversationClosed() {
      return conversationClosed
    },
    advanceJournal: () => {
      sequence += 1
    }
  }
}

describe('StructuredAgentSessionIdleSweep outdated CLI retirement', () => {
  it('keeps an idle child under Never when the CLI binary has not changed', async () => {
    const h = createIdleSweepHarness({
      idleMs: () => null,
      lastActivityAt: 0,
      now: STRUCTURED_AGENT_SESSION_CLI_UPGRADE_SWEEP_GRACE_MS + 10_000,
      isCliBinaryOutdated: () => false
    })

    await h.sweep.tick()

    expect(h.outdatedSpy).toHaveBeenCalledTimes(1)
    expect(h.confirmIdleSpy).not.toHaveBeenCalled()
    expect(h.stopped).toEqual([])
    expect(h.conversationClosed).toBe(false)
    expect(h.session.child).not.toBeNull()
  })

  it('waits for the quiet grace period before checking or sweeping an upgraded child under Never', async () => {
    const h = createIdleSweepHarness({
      idleMs: () => null,
      lastActivityAt: 50_000,
      now: 50_000 + STRUCTURED_AGENT_SESSION_CLI_UPGRADE_SWEEP_GRACE_MS - 1,
      isCliBinaryOutdated: () => true
    })

    await h.sweep.tick()

    expect(h.outdatedSpy).not.toHaveBeenCalled()
    expect(h.confirmIdleSpy).not.toHaveBeenCalled()
    expect(h.stopped).toEqual([])
    expect(h.session.child).not.toBeNull()
  })

  it('stops only the outdated child under Never once quiet and confirmed idle, without closing the conversation handle', async () => {
    const h = createIdleSweepHarness({
      idleMs: () => null,
      lastActivityAt: 10_000,
      now: 10_000 + STRUCTURED_AGENT_SESSION_CLI_UPGRADE_SWEEP_GRACE_MS,
      isCliBinaryOutdated: () => true,
      confirmIdle: () => Promise.resolve('idle')
    })

    await h.sweep.tick()

    expect(h.confirmIdleSpy).toHaveBeenCalledTimes(1)
    expect(h.stopped).toEqual([{ evictedBy: 'cli-upgrade-sweep', allowed: true }])
    expect(h.session.child).toBeNull()
    expect(h.conversationClosed).toBe(false)
  })

  it('skips outdated CLI sweep when work is owed or active', async () => {
    for (const busy of [
      { activeTurn: true },
      { queuedSubmission: true },
      { childWorkOpen: true },
      { deliveryActive: true }
    ]) {
      const h = createIdleSweepHarness({
        idleMs: () => null,
        lastActivityAt: 0,
        now: STRUCTURED_AGENT_SESSION_CLI_UPGRADE_SWEEP_GRACE_MS + 5_000,
        isCliBinaryOutdated: () => true,
        ...busy
      })

      await h.sweep.tick()

      expect(h.outdatedSpy).not.toHaveBeenCalled()
      expect(h.stopped).toEqual([])
      expect(h.touched).toBe(1)
      expect(h.session.child).not.toBeNull()
    }
  })

  it('skips outdated CLI sweep when confirmIdle returns busy or unknown', async () => {
    const busyHarness = createIdleSweepHarness({
      idleMs: () => null,
      lastActivityAt: 0,
      now: STRUCTURED_AGENT_SESSION_CLI_UPGRADE_SWEEP_GRACE_MS + 5_000,
      isCliBinaryOutdated: () => true,
      confirmIdle: () => Promise.resolve('busy')
    })
    await busyHarness.sweep.tick()
    expect(busyHarness.stopped).toEqual([])
    expect(busyHarness.touched).toBe(1)
    expect(busyHarness.session.child).not.toBeNull()

    const unknownHarness = createIdleSweepHarness({
      idleMs: () => null,
      lastActivityAt: 0,
      now: STRUCTURED_AGENT_SESSION_CLI_UPGRADE_SWEEP_GRACE_MS + 5_000,
      isCliBinaryOutdated: () => true,
      confirmIdle: () => Promise.resolve('unknown')
    })
    await unknownHarness.sweep.tick()
    expect(unknownHarness.stopped).toEqual([])
    expect(unknownHarness.touched).toBe(0)
    expect(unknownHarness.session.child).not.toBeNull()
  })

  it('aborts the stop atomically when the journal moves after confirmIdle', async () => {
    const h = createIdleSweepHarness({
      idleMs: () => null,
      lastActivityAt: 0,
      now: STRUCTURED_AGENT_SESSION_CLI_UPGRADE_SWEEP_GRACE_MS + 5_000,
      isCliBinaryOutdated: () => true,
      confirmIdle: () => Promise.resolve('idle')
    })
    // Simulate a write landing while confirmIdle is in flight, after unchanged() is captured during pass 2:
    // advance journal during the second outdated check (which runs after unchanged() capture).
    let outdatedCalls = 0
    h.outdatedSpy.mockImplementation(() => {
      outdatedCalls += 1
      if (outdatedCalls === 2) {
        h.advanceJournal()
      }
      return true
    })

    await h.sweep.tick()

    expect(h.stopped).toEqual([{ evictedBy: 'cli-upgrade-sweep', allowed: false }])
    expect(h.session.child).not.toBeNull()
  })

  it('retires outdated children before a finite idle window expires, and skips outdated checks once normal idle expires', async () => {
    const earlySweep = createIdleSweepHarness({
      idleMs: () => 30 * 60_000,
      lastActivityAt: 0,
      now: 2 * 60_000,
      isCliBinaryOutdated: () => true
    })
    await earlySweep.sweep.tick()
    expect(earlySweep.stopped).toEqual([{ evictedBy: 'cli-upgrade-sweep', allowed: true }])
    expect(earlySweep.conversationClosed).toBe(false)

    const normalSweep = createIdleSweepHarness({
      idleMs: () => 30 * 60_000,
      lastActivityAt: 0,
      now: 35 * 60_000,
      isCliBinaryOutdated: () => true
    })
    await normalSweep.sweep.tick()
    expect(normalSweep.outdatedSpy).not.toHaveBeenCalled()
    expect(normalSweep.stopped).toEqual([{ evictedBy: 'idle-sweep', allowed: true }])
    expect(normalSweep.conversationClosed).toBe(true)
  })
})
