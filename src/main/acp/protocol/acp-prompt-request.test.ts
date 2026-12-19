import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { KIMI_ACP_DIALECT } from '../acp-dialects/kimi-dialect'
import { OMP_ACP_DIALECT } from '../acp-dialects/omp-dialect'
import { AcpAgentError } from '../transport/acp-errors'
import { AcpPromptRequest } from './acp-prompt-request'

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

  it('gives up a busy retry loop after a bounded window and reports the refusal', async () => {
    const prompts = new AcpPromptRequest(KIMI_ACP_DIALECT.promptBusy)
    const busy = new AcpAgentError(-32600, 'Invalid request: another turn is already in progress', {
      code: 'turn.agent_busy'
    })
    let calls = 0
    const pending = prompts.run(async () => {
      calls += 1
      throw busy
    })
    const rejection = expect(pending).rejects.toBe(busy)

    // Retries stay quiet within the bound (1s + 2s + 4s + 8s + 16s backoffs land before it).
    await vi.advanceTimersByTimeAsync(29_000)
    expect(prompts.waitingToRetry).toBe(true)
    const quietCalls = calls
    expect(quietCalls).toBeGreaterThan(1)

    // Past the bound the next refusal surfaces instead of waiting forever.
    await vi.advanceTimersByTimeAsync(60_000)
    await rejection
    expect(calls).toBeLessThanOrEqual(quietCalls + 2)
    expect(prompts.waitingToRetry).toBe(false)
  })
})
