import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { StructuredAgentSessionStartupAttempts } from './structured-agent-session-startup-attempt'
import type { StructuredAgentSessionExpiredStartup } from './structured-agent-session-startup-tracking'
import type { StructuredAgentSessionStartupCeilingCaps } from './structured-agent-session-startup-ceiling-caps'

// A hung start of an automatic restart continuation gives its slot back at the shorter cap rather
// than the ordinary ten-minute ceiling.

const MINUTE = 60_000

let expire: ReturnType<typeof vi.fn<(expired: StructuredAgentSessionExpiredStartup) => void>>
let attempts: StructuredAgentSessionStartupAttempts
let caps: StructuredAgentSessionStartupCeilingCaps

beforeEach(() => {
  vi.useFakeTimers()
  expire = vi.fn<(expired: StructuredAgentSessionExpiredStartup) => void>()
  attempts = new StructuredAgentSessionStartupAttempts({ expire, now: () => Date.now() })
  caps = attempts.caps
})

afterEach(() => {
  attempts.dispose()
  vi.useRealTimers()
})

describe('capping a start ceiling', () => {
  it('expires a start begun under a cap at the cap', () => {
    const release = caps.cap('chat', 'continuation-1', 3 * MINUTE)
    attempts.begin('chat', 'attempt-1', undefined, 'continuation-1')
    vi.advanceTimersByTime(3 * MINUTE - 1)
    expect(expire).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(expire).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 'chat' }))
    release()
  })

  it('keeps the ordinary ceiling for a start another send causes, and after release', () => {
    const release = caps.cap('capped', 'continuation-1', 3 * MINUTE)
    // A person's own send in the same chat while the cap is held.
    const manual = attempts.begin('capped', 'attempt-1', undefined, 'person-send')
    attempts.begin('other', 'attempt-2', undefined, 'continuation-1')
    release()
    vi.advanceTimersByTime(9 * MINUTE)
    expect(expire).not.toHaveBeenCalled()
    expect(attempts.pastCeiling(Date.now() - 9 * MINUTE, manual.result.ceilingMs)).toBe(false)
    vi.advanceTimersByTime(MINUTE)
    expect(expire).toHaveBeenCalledTimes(2)
  })

  it("reads the start's own ceiling in the retry loop check", () => {
    caps.cap('chat', 'continuation-1', 3 * MINUTE)
    const capped = attempts.begin('chat', 'attempt-1', undefined, 'continuation-1')
    expect(attempts.pastCeiling(Date.now() - 3 * MINUTE, capped.result.ceilingMs)).toBe(true)
    expect(attempts.pastCeiling(Date.now() - 3 * MINUTE)).toBe(false)
  })
})
