import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { isFirstWorkGenerationBackingOff } from './first-work-generation-backoff'
import {
  resetFirstWorkBranchRenameState,
  startFirstWorkAttempt,
  waitForFirstWorkAttempt,
  type FirstWorkRenameVerdict
} from './first-work-rename-attempts'

const ID = 'repo-1::/repo/barracuda-208'

describe('waitForFirstWorkAttempt', () => {
  beforeEach(() => resetFirstWorkBranchRenameState())

  it('hands a client the running attempt’s own result, and nothing once it is over', async () => {
    let finish!: () => void
    const started = startFirstWorkAttempt(
      ID,
      'incarnation',
      () =>
        new Promise((resolve) => {
          finish = () => resolve({ outcome: { kind: 'failed' }, settles: false })
        }),
      { readIncarnation: () => 'incarnation' }
    )
    expect(waitForFirstWorkAttempt(ID, started.attemptId + 1)).toBeNull()
    const waited = waitForFirstWorkAttempt(ID, started.attemptId)
    finish()
    expect(await waited).toMatchObject({
      attemptId: started.attemptId,
      outcome: { kind: 'failed' }
    })
    expect(waitForFirstWorkAttempt(ID, started.attemptId)).toBeNull()
  })
})

describe('superseded completion', () => {
  const T0 = Date.UTC(2026, 0, 1)
  const noBranch: FirstWorkRenameVerdict = {
    outcome: { kind: 'deferred', reason: 'interrupted' },
    settles: false,
    noBranch: true
  }
  beforeEach(() => {
    resetFirstWorkBranchRenameState()
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(T0)
  })
  afterEach(() => vi.useRealTimers())

  it('leaves the successor’s pause intact when the older attempt finishes late', async () => {
    const deps = { readIncarnation: () => 'incarnation' }
    let finishOld!: () => void
    const old = startFirstWorkAttempt(
      ID,
      'incarnation',
      (attempt) => {
        attempt.expireLookup()
        return new Promise((resolve) => (finishOld = () => resolve(noBranch)))
      },
      deps
    )
    await startFirstWorkAttempt(ID, 'incarnation', async () => noBranch, deps).promise
    vi.setSystemTime(T0 + 10_000)
    finishOld()
    await old.promise
    // The successor's window still ends 30 s after its own completion, not the older one's.
    expect(isFirstWorkGenerationBackingOff(ID, 'incarnation', T0 + 29_999)).toBe(true)
    expect(isFirstWorkGenerationBackingOff(ID, 'incarnation', T0 + 30_000)).toBe(false)
  })
})
