import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { restedWorkerWakeEligible } from './restored-mail-rested-wake'
import { createRuntimeRestoredMailRedrive } from '../notifications/restored-mail-redrive'

// One session per case: its record, its process verdict and the chat its mailbox's worker custody
// names. The real custody and chain are in restored-mail-rested-wake-chain.test.ts.
type CaseState = {
  record: unknown
  process: 'live' | 'exited' | 'unverifiable'
  custody: string | null
  running: boolean
}
const state = vi.hoisted((): CaseState => ({
  record: undefined,
  process: 'exited',
  custody: 'session-asleep',
  running: false
}))

vi.mock(
  '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry',
  () => ({
    getStructuredAgentSessionHost: () => ({
      agentRunning: () => state.running,
      deps: { store: { getRecord: () => state.record } }
    })
  })
)
vi.mock('../../terminal-authority/structured-sessions/structured-worker-authority', () => ({
  observeStructuredSession: () => ({ status: state.process })
}))
vi.mock('../routing/structured-session-mail-target', () => ({
  structuredWorkerMailboxCustody: () =>
    state.custody ? { sessionId: state.custody, dispatchId: null } : 'elsewhere'
}))

const WORKER = 'structworker_0123456789abcdef'

function restedRecord(
  fences: { runtimeFence: number; ownerFence: number } = {
    runtimeFence: 8,
    ownerFence: 7
  }
) {
  return {
    restedAt: { at: 1, ownerFence: 7, releasedFence: 8 },
    lease: {
      runtimeFence: fences.runtimeFence,
      claimStatus: 'released',
      ownerProcess: null,
      unreconciled: false,
      handoffStage: null,
      deathEvidence: { ownerFence: fences.ownerFence }
    }
  }
}

beforeEach(() => {
  state.record = restedRecord()
  state.process = 'exited'
  state.custody = 'session-asleep'
  state.running = false
})
afterEach(() => vi.useRealTimers())

describe('which restored mail wakes a sleeping chat', () => {
  it('wakes a held worker asleep for inactivity, through its Dispatch or its own handle', () => {
    expect(restedWorkerWakeEligible('dispatch:ctx_1', 'session-asleep', null)).toBe(true)
    expect(restedWorkerWakeEligible(WORKER, 'session-asleep', null)).toBe(true)
  })

  it('never wakes a coordinator, a session address or any other non-worker mailbox', () => {
    expect(restedWorkerWakeEligible('run:run_1', 'session-asleep', null)).toBe(false)
    expect(
      restedWorkerWakeEligible(
        'orca_session_id:11111111-1111-4111-8111-111111111111',
        'session-asleep',
        null
      )
    ).toBe(false)
    expect(restedWorkerWakeEligible('term_1', 'session-asleep', null)).toBe(false)
  })

  it('does not wake a worker it does not hold, one never rested, or one whose wake already failed', () => {
    state.custody = 'someone-else'
    expect(restedWorkerWakeEligible('dispatch:ctx_1', 'session-asleep', null)).toBe(false)
    state.custody = 'session-asleep'
    state.record = { ...restedRecord(), restedAt: undefined }
    expect(restedWorkerWakeEligible('dispatch:ctx_1', 'session-asleep', null)).toBe(false)
    // A failed wake moved the fence: restored mail leaves it for the next ordinary message.
    state.record = restedRecord({ runtimeFence: 10, ownerFence: 9 })
    expect(restedWorkerWakeEligible('dispatch:ctx_1', 'session-asleep', null)).toBe(false)
  })

  it('does not wake a session whose process is not proven gone', () => {
    state.process = 'unverifiable'
    expect(restedWorkerWakeEligible('dispatch:ctx_1', 'session-asleep', null)).toBe(false)
  })
})

describe('restored mail redrive', () => {
  it('delivers once to a sleeping held worker and to nobody released', () => {
    vi.useFakeTimers()
    const delivered: string[] = []
    const redrive = createRuntimeRestoredMailRedrive({
      hasDb: () => true,
      closedForQuit: () => false,
      resolveTarget: (handle) =>
        handle === 'run:run_1'
          ? { sessionId: 'session-coordinator' }
          : { sessionId: 'session-asleep' },
      restedWorker: (handle, sessionId) => restedWorkerWakeEligible(handle, sessionId, null),
      deliver: (handle) => {
        delivered.push(handle)
      },
      now: () => Date.now()
    })
    redrive.start(['dispatch:ctx_1', 'run:run_1'])
    for (let step = 0; step < 50 && vi.getTimerCount() > 0; step++) {
      vi.advanceTimersToNextTimer()
    }
    expect(delivered).toEqual(['dispatch:ctx_1'])
    expect(redrive.pending).toBe(0)
  })
})
