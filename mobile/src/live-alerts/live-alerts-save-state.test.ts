import { describe, expect, it } from 'vitest'
import {
  adoptLoaded,
  beginSave,
  initialSaveState,
  saveFailed,
  saveSucceeded
} from './live-alerts-save-state'

const ON = { enabled: true }
const OFF = { enabled: false }

describe('live alerts save state', () => {
  it('rolls the switch back to the stored value when a save fails', () => {
    const started = beginSave(initialSaveState(ON), OFF)
    expect(started.shown).toEqual(OFF)
    const failed = saveFailed(started, ON, OFF)
    expect(failed.shown).toEqual(ON)
    // The value the user asked for survives, so Retry can apply it rather than just hiding.
    expect(failed.failed).toEqual(OFF)
  })

  it('retries the failed value, and clears it once the retry lands', () => {
    const failed = saveFailed(beginSave(initialSaveState(ON), OFF), ON, OFF)
    const retry = beginSave(failed, failed.failed ?? ON)
    expect(retry.shown).toEqual(OFF)
    expect(saveSucceeded(retry, OFF)).toEqual({ shown: OFF, failed: null, saving: false })
  })

  it('keeps the rollback when the retry fails too', () => {
    const failed = saveFailed(beginSave(initialSaveState(ON), OFF), ON, OFF)
    const retry = beginSave(failed, failed.failed ?? ON)
    expect(saveFailed(retry, ON, OFF)).toEqual({ shown: ON, failed: OFF, saving: false })
  })

  it('ignores a second toggle while a save is in flight', () => {
    const started = beginSave(initialSaveState(ON), OFF)
    expect(beginSave(started, ON)).toBe(started)
  })

  it('does not let a slow load overwrite an in-flight save', () => {
    const started = beginSave(initialSaveState(ON), OFF)
    expect(adoptLoaded(started, ON).shown).toEqual(OFF)
    expect(adoptLoaded(initialSaveState(ON), OFF).shown).toEqual(OFF)
  })
})
