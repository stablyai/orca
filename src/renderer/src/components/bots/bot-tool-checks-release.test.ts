// @vitest-environment happy-dom
import { cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useBotTools } from './bot-tool-checks'

const asked = vi.hoisted(() => {
  const state: { signals: AbortSignal[]; other: string[] } = { signals: [], other: [] }
  return state
})
vi.mock('@/lib/bot-hosts', () => ({
  botRefKey: (bot: { hostId: string; id: string }) => `${bot.hostId}:${bot.id}`,
  isSameBot: (a: { hostId: string; id: string }, b: { hostId: string; id: string }) =>
    a.hostId === b.hostId && a.id === b.id,
  callBotRpc: async (
    _bot: unknown,
    method: string,
    _params: unknown,
    options?: { signal?: AbortSignal; abortableLocal?: boolean }
  ) => {
    if (method === 'bots.tools.problems') {
      asked.signals.push(options!.signal!)
      expect(options?.abortableLocal).toBe(true)
      return new Promise(() => {})
    }
    if (method !== 'bots.tools.list') {
      asked.other.push(method)
    }
    return { own: [{ name: 'app', detail: 'https://app', remote: true }] }
  }
}))
vi.mock('@/lib/bot-catalog', () => ({ useBots: () => [], readHostBots: () => [] }))

afterEach(cleanup)

it('lets go of the shared check only when its last reader closes', async () => {
  const bot = { hostId: 'local' as const, id: 'bot' }
  const tools = renderHook(() => useBotTools(bot, 'check'))
  const card = renderHook(() => useBotTools(bot, 'check'))
  await waitFor(() => expect(asked.signals).toHaveLength(1))

  tools.unmount()
  expect(asked.signals[0]!.aborted).toBe(false)
  card.unmount()
  expect(asked.signals[0]!.aborted).toBe(true)
  // The request's own end stops the host's work; nothing else is sent.
  expect(asked.other).toEqual([])
})
