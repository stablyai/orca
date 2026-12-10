import { beforeEach, describe, expect, it } from 'vitest'
import {
  FIRST_WORK_NO_BRANCH_PAUSE_LIMIT,
  clearFirstWorkAutomaticPause,
  isFirstWorkGenerationBackingOff,
  pauseFirstWorkAutomaticAttempts,
  recordFirstWorkGenerationFailure,
  resetFirstWorkGenerationBackoff
} from './first-work-generation-backoff'

const ID = 'repo-1::/repo/barracuda-208'
const INC = 'incarnation-1'
const T0 = 1_000_000
const gated = (at: number, id = ID, incarnation = INC) =>
  isFirstWorkGenerationBackingOff(id, incarnation, at)

describe('no-branch pause', () => {
  beforeEach(() => resetFirstWorkGenerationBackoff())

  it('gates for 30 s from the time it was armed, then expires silently', () => {
    pauseFirstWorkAutomaticAttempts(ID, INC, T0)
    expect(gated(T0 + 29_999)).toBe(true)
    expect(gated(T0 + 30_000)).toBe(false)
    // Dropped on lookup: an earlier clock reading no longer finds it.
    expect(gated(T0 + 1)).toBe(false)
  })

  it('never gates another incarnation, and drops the stale entry', () => {
    pauseFirstWorkAutomaticAttempts(ID, INC, T0)
    expect(gated(T0 + 1, ID, 'incarnation-2')).toBe(false)
    expect(gated(T0 + 1)).toBe(false)
  })

  it('leaves a real generation deadline and its escalation intact when armed and cleared', () => {
    recordFirstWorkGenerationFailure(ID, INC, T0)
    recordFirstWorkGenerationFailure(ID, INC, T0) // second failure: 2 min
    pauseFirstWorkAutomaticAttempts(ID, INC, T0)
    clearFirstWorkAutomaticPause(ID)
    expect(gated(T0 + 119_999)).toBe(true)
    expect(gated(T0 + 120_000)).toBe(false)

    // An expired pause leaves the failure count alone: the next failure escalates.
    pauseFirstWorkAutomaticAttempts(ID, INC, T0 + 120_000)
    expect(gated(T0 + 150_000)).toBe(false)
    recordFirstWorkGenerationFailure(ID, INC, T0 + 150_000) // third failure: 30 min
    expect(gated(T0 + 150_000 + 1_799_999)).toBe(true)
    expect(gated(T0 + 150_000 + 1_800_000)).toBe(false)
  })

  it('evicts only the oldest pause past the cap, never a failure record', () => {
    recordFirstWorkGenerationFailure('failing', INC, T0)
    for (let i = 0; i <= FIRST_WORK_NO_BRANCH_PAUSE_LIMIT; i++) {
      pauseFirstWorkAutomaticAttempts(`ws-${i}`, INC, T0)
    }
    expect(gated(T0 + 1, 'ws-0')).toBe(false)
    expect(gated(T0 + 1, 'ws-1')).toBe(true)
    expect(gated(T0 + 1, `ws-${FIRST_WORK_NO_BRANCH_PAUSE_LIMIT}`)).toBe(true)
    expect(gated(T0 + 1, 'failing')).toBe(true)
  })
})
