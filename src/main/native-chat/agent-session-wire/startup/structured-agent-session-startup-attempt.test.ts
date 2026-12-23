import { afterEach, describe, expect, it, vi } from 'vitest'
import { StructuredAgentSessionStartupAttempts } from './structured-agent-session-startup-attempt'
import type { StructuredAgentSessionStartupAttempt } from './structured-agent-session-startup-attempt-contract'
import type { StructuredAgentSessionStartupSettled } from './structured-agent-session-startup-tracking'

afterEach(() => {
  vi.useRealTimers()
})

describe('startup attempts', () => {
  it('keeps the ceiling expiry when the aborted spawn’s root exits afterwards', () => {
    vi.useFakeTimers()
    let now = 0
    let exitRoot = (): void => {}
    const expire = vi.fn()
    const settled: StructuredAgentSessionStartupSettled[] = []
    const attempts = new StructuredAgentSessionStartupAttempts({
      expire,
      settled: (entry) => settled.push(entry),
      limits: { ceilingMs: 50 },
      now: () => now
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: startup tracking reads only the attempt id, the agent and the root-exit listener.
    const attempt = {
      attemptId: 'a1',
      identity: { agent: 'claude' },
      events: {
        onRootExit: (listener: () => void) => {
          exitRoot = listener
          return () => {}
        }
      }
    } as unknown as StructuredAgentSessionStartupAttempt

    attempts.track('s1', attempt).spawned()
    now = 50
    vi.advanceTimersByTime(50)
    expect(expire).toHaveBeenCalledTimes(1)

    now = 550
    exitRoot()
    vi.runAllTimers()
    attempts.abandon('s1', 'a1')

    expect(expire).toHaveBeenCalledTimes(1)
    expect(settled).toEqual([{ agent: 'claude', outcome: 'ceiling', durationMs: 50 }])
  })
})
