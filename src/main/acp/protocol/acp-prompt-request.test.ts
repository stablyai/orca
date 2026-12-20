import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { KIMI_ACP_DIALECT } from '../acp-dialects/kimi-dialect'
import { OMP_ACP_DIALECT } from '../acp-dialects/omp-dialect'
import { AcpAgentError } from '../transport/acp-errors'
import { AcpPromptRequest, cancelledAcpPromptRefusal } from './acp-prompt-request'

describe('AcpPromptRequest', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('retries only Kimi turn.agent_busy -32600 refusals and fails fast on other -32600 errors', async () => {
    const prompts = new AcpPromptRequest(KIMI_ACP_DIALECT.promptBusy)
    let attempts = 0
    const pending = prompts.run(async () => {
      attempts += 1
      if (attempts === 1) {
        throw new AcpAgentError(-32600, 'Invalid request: another turn is already in progress', {
          code: 'turn.agent_busy'
        })
      }
      return { stopReason: 'end_turn' }
    })

    await vi.advanceTimersByTimeAsync(1_000)
    await expect(pending).resolves.toEqual({ stopReason: 'end_turn' })
    expect(attempts).toBe(2)

    for (const nonBusy of [
      new AcpAgentError(-32600, 'Invalid request: missing field'),
      new AcpAgentError(-32600, 'Invalid request: another turn is already in progress'),
      new AcpAgentError(-32600, 'Invalid request: occupied', { code: 'session.occupied' }),
      new AcpAgentError(-32600, 'Invalid request: stale', { code: 'session.stale' }),
      new AcpAgentError(-32003, 'Session busy', { reason: 'session_busy' })
    ]) {
      let calls = 0
      await expect(
        prompts.run(async () => {
          calls += 1
          throw nonBusy
        })
      ).rejects.toBe(nonBusy)
      expect(calls).toBe(1)
    }
  })

  it('cancels a waiting Kimi retry immediately and preserves OMP-only busy matching', async () => {
    const kimi = new AcpPromptRequest(KIMI_ACP_DIALECT.promptBusy)
    const cancelled = kimi.run(async () => {
      throw new AcpAgentError(-32600, 'Invalid request: another turn is already in progress', {
        code: 'turn.agent_busy'
      })
    })
    await vi.advanceTimersByTimeAsync(0)
    expect(kimi.waitingToRetry).toBe(true)
    kimi.cancel()
    await expect(cancelled).resolves.toEqual({ stopReason: 'cancelled' })
    expect(kimi.waitingToRetry).toBe(false)

    const omp = new AcpPromptRequest(OMP_ACP_DIALECT.promptBusy)
    let ompAttempts = 0
    const ompPending = omp.run(async () => {
      ompAttempts += 1
      if (ompAttempts === 1) {
        throw new AcpAgentError(-32003, 'Session busy', { reason: 'session_busy' })
      }
      return { stopReason: 'end_turn' }
    })
    await vi.advanceTimersByTimeAsync(1_000)
    await expect(ompPending).resolves.toEqual({ stopReason: 'end_turn' })
    expect(ompAttempts).toBe(2)

    const kimiBusy = new AcpAgentError(
      -32600,
      'Invalid request: another turn is already in progress',
      {
        code: 'turn.agent_busy'
      }
    )
    let ompCrossCalls = 0
    await expect(
      omp.run(async () => {
        ompCrossCalls += 1
        throw kimiBusy
      })
    ).rejects.toBe(kimiBusy)
    expect(ompCrossCalls).toBe(1)

    const generic = new AcpPromptRequest(undefined)
    let genericCalls = 0
    await expect(
      generic.run(async () => {
        genericCalls += 1
        throw kimiBusy
      })
    ).rejects.toBe(kimiBusy)
    expect(genericCalls).toBe(1)
  })

  it('keeps retrying Kimi busy refusals past 60s, clears busy waits immediately on cancel, and tags local cancellation', async () => {
    const busy = new AcpAgentError(-32600, 'Invalid request: another turn is already in progress', {
      code: 'turn.agent_busy'
    })
    const kimi = new AcpPromptRequest(KIMI_ACP_DIALECT.promptBusy)
    const events: string[] = []
    let kimiAttempts = 0
    const recovered = kimi.run(
      async () => {
        kimiAttempts += 1
        if (kimiAttempts <= 15) {
          throw busy
        }
        return { stopReason: 'end_turn' }
      },
      {
        onBusyWait: ({ delayMs, attempt }) => events.push(`wait:${attempt}:${delayMs}`),
        onBusyClear: () => events.push('clear')
      }
    )

    await vi.advanceTimersByTimeAsync(70_000)
    await expect(recovered).resolves.toEqual({ stopReason: 'end_turn' })
    expect(kimiAttempts).toBe(16)
    expect(events[0]).toBe('wait:1:1000')
    expect(events[1]).toBe('wait:2:2000')
    expect(events.filter((entry) => entry === 'clear')).toEqual(['clear'])
    expect(events.at(-1)).toBe('clear')

    // Local cancellation during backoff tags the refusal and clears the busy wait once.
    const cancelEvents: string[] = []
    const cancelledRun = kimi.run(
      async () => {
        throw busy
      },
      {
        onBusyWait: ({ attempt }) => cancelEvents.push(`wait:${attempt}`),
        onBusyClear: () => cancelEvents.push('clear')
      }
    )
    await vi.advanceTimersByTimeAsync(0)
    kimi.cancel()
    const cancelledResult = await cancelledRun
    expect(cancelledResult).toEqual({ stopReason: 'cancelled' })
    expect(cancelledAcpPromptRefusal(cancelledResult)).toBe(busy)
    expect(cancelEvents).toEqual(['wait:1', 'clear'])

    // Cancel while a retry attempt is still pending clears busy wait immediately before the RPC settles.
    const midRetryEvents: string[] = []
    let rejectInFlight: ((error: unknown) => void) | undefined
    let midAttempts = 0
    const midCancelled = kimi.run(
      () => {
        midAttempts += 1
        if (midAttempts === 1) {
          return Promise.reject(busy)
        }
        return new Promise((_, reject) => {
          rejectInFlight = reject
        })
      },
      {
        onBusyWait: ({ attempt }) => midRetryEvents.push(`wait:${attempt}`),
        onBusyClear: () => midRetryEvents.push('clear')
      }
    )
    await vi.advanceTimersByTimeAsync(1_000)
    expect(midRetryEvents).toEqual(['wait:1'])
    kimi.cancel()
    // Cleared synchronously on cancel, even before the pending retry RPC answers.
    expect(midRetryEvents).toEqual(['wait:1', 'clear'])
    rejectInFlight?.(busy)
    const midResult = await midCancelled
    expect(midResult).toEqual({ stopReason: 'cancelled' })
    expect(cancelledAcpPromptRefusal(midResult)).toBe(busy)
    expect(midRetryEvents).toEqual(['wait:1', 'clear'])

    // Agent-returned cancellation on an accepted retry is not tagged as a refusal.
    let agentCancelAttempts = 0
    const agentCancelled = kimi.run(async () => {
      agentCancelAttempts += 1
      if (agentCancelAttempts === 1) {
        throw busy
      }
      return { stopReason: 'cancelled' }
    })
    await vi.advanceTimersByTimeAsync(1_000)
    const agentCancelResult = await agentCancelled
    expect(agentCancelResult).toEqual({ stopReason: 'cancelled' })
    expect(cancelledAcpPromptRefusal(agentCancelResult)).toBeUndefined()
  })
})
