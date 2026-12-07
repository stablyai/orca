import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AcpAgentError } from '../transport/acp-errors'
import { AcpPromptRequest } from './acp-prompt-request'

describe('AcpPromptRequest', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('retries Kimi busy-turn -32600 errors in message or data until accepted', async () => {
    const prompts = new AcpPromptRequest(true)
    let attempts = 0
    const promise = prompts.run(async () => {
      attempts += 1
      if (attempts === 1) {
        throw new AcpAgentError(-32600, 'Invalid request: another turn is already in progress')
      }
      if (attempts === 2) {
        throw new AcpAgentError(-32600, 'Invalid request', 'another turn is already in progress')
      }
      return { stopReason: 'end_turn' }
    })

    await vi.advanceTimersByTimeAsync(1_000)
    expect(attempts).toBe(2)
    await vi.advanceTimersByTimeAsync(2_000)
    await expect(promise).resolves.toEqual({ stopReason: 'end_turn' })
    expect(attempts).toBe(3)
    expect(prompts.waitingToRetry).toBe(false)
  })

  it('does not retry non-busy -32600 errors', async () => {
    const prompts = new AcpPromptRequest(true)
    const request = vi.fn(async () => {
      throw new AcpAgentError(-32600, 'Invalid request: missing field')
    })

    await expect(prompts.run(request)).rejects.toThrow('Invalid request: missing field')
    expect(request).toHaveBeenCalledTimes(1)
  })

  it('does not retry busy errors when retryBusy is false', async () => {
    const prompts = new AcpPromptRequest(false)
    const request = vi.fn(async () => {
      throw new AcpAgentError(-32600, 'Invalid request: another turn is already in progress')
    })

    await expect(prompts.run(request)).rejects.toThrow('another turn is already in progress')
    expect(request).toHaveBeenCalledTimes(1)
  })

  it('returns cancelled immediately when cancel() is called while waiting to retry', async () => {
    const prompts = new AcpPromptRequest(true)
    const promise = prompts.run(async () => {
      throw new AcpAgentError(-32600, 'Invalid request: another turn is already in progress')
    })

    await vi.advanceTimersByTimeAsync(0)
    expect(prompts.waitingToRetry).toBe(true)
    prompts.cancel()
    await expect(promise).resolves.toEqual({ stopReason: 'cancelled' })
    expect(prompts.waitingToRetry).toBe(false)
  })
})
