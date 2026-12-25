import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  IDLE_DICTATION_CLOCK,
  startDictationClock,
  transitionDictationClock
} from './dictation-inline-store'

describe('dictation recording clock transitions', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('freezes elapsed duration when stopped after capture starts', () => {
    const now = vi.spyOn(performance, 'now')
    now.mockReturnValueOnce(1_000)
    const started = startDictationClock(IDLE_DICTATION_CLOCK, 'starting')
    expect(started).toEqual({ startedAt: 1_000, stoppedAt: null })

    now.mockReturnValueOnce(11_000)
    const stopped = transitionDictationClock(started, 'stopping')
    expect(stopped).toEqual({ startedAt: 1_000, stoppedAt: 11_000 })

    // Later transitions before idle keep the frozen stop timestamp intact.
    now.mockReturnValueOnce(16_000)
    expect(transitionDictationClock(stopped, 'error')).toEqual({
      startedAt: 1_000,
      stoppedAt: 11_000
    })
    expect(transitionDictationClock(stopped, 'idle')).toEqual(IDLE_DICTATION_CLOCK)
  })

  it('leaves the clock unset when a stop is queued before capture goes live', () => {
    const now = vi.spyOn(performance, 'now')
    now.mockReturnValue(5_000)

    const queuedStop = transitionDictationClock(IDLE_DICTATION_CLOCK, 'stopping')
    expect(queuedStop).toEqual(IDLE_DICTATION_CLOCK)

    // startCapture resolving after the queued stop must not start an unfrozen clock.
    const afterCaptureResolves = startDictationClock(queuedStop, 'stopping')
    expect(afterCaptureResolves).toEqual(IDLE_DICTATION_CLOCK)
  })
})
