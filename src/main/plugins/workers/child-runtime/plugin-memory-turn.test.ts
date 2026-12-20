import { describe, expect, it, vi } from 'vitest'
import type { BotMemoryProvider } from '../../../../shared/plugins/workers/plugin-worker-orca-api'
import { runMemoryTurn } from './plugin-memory-turn'

const signal = new AbortController().signal

function params(phase: 'beforeTurn' | 'afterTurn', text = 'remember this') {
  return { phase, botId: 'bot-1', text }
}

describe('runMemoryTurn', () => {
  it('reports an unregistered provider instead of answering as a handled no-op', async () => {
    await expect(runMemoryTurn(undefined, params('beforeTurn'), signal)).resolves.toEqual({
      status: 'unhandled'
    })
    await expect(runMemoryTurn(undefined, params('afterTurn'), signal)).resolves.toEqual({
      status: 'unhandled'
    })
  })

  it('treats a registered provider without afterTurn as a handled success', async () => {
    const provider: BotMemoryProvider = { beforeTurn: async () => null }
    await expect(runMemoryTurn(provider, params('afterTurn'), signal)).resolves.toEqual({
      status: 'handled',
      note: null
    })
  })

  it('returns a bounded beforeTurn note with the provider input', async () => {
    const beforeTurn = vi.fn(async () => 'x'.repeat(5000))
    const provider: BotMemoryProvider = { beforeTurn }
    const result = await runMemoryTurn(provider, params('beforeTurn', 'hello'), signal)
    expect(result).toEqual({ status: 'handled', note: 'x'.repeat(4000) })
    expect(beforeTurn).toHaveBeenCalledWith({ botId: 'bot-1', text: 'hello' }, signal)
  })

  it('runs afterTurn with the provider input and answers handled', async () => {
    const afterTurn = vi.fn(async () => undefined)
    const provider: BotMemoryProvider = { beforeTurn: async () => null, afterTurn }
    const result = await runMemoryTurn(provider, params('afterTurn', 'hello'), signal)
    expect(result).toEqual({ status: 'handled', note: null })
    expect(afterTurn).toHaveBeenCalledWith({ botId: 'bot-1', text: 'hello' }, signal)
  })

  it('forwards the host-verified chat scope to the provider input', async () => {
    const beforeTurn = vi.fn(async () => null)
    const provider: BotMemoryProvider = { beforeTurn }
    const scope = {
      chatVisibility: 'shared-channel' as const,
      isSharedChannel: true,
      externalWorkspaceId: 'T1',
      externalChannelId: 'C1',
      requesterId: 'U2',
      isOwnerRequester: false,
      personalMemoryAllowed: false
    }
    await runMemoryTurn(provider, { ...params('beforeTurn', 'hello'), ...scope }, signal)
    expect(beforeTurn).toHaveBeenCalledWith({ botId: 'bot-1', text: 'hello', ...scope }, signal)
  })
})
