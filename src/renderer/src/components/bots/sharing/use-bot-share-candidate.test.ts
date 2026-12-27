// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useBotShareCandidate } from './use-bot-share-candidate'

const prepare = vi.hoisted(() => vi.fn())
vi.mock('./bot-share-rpc', () => ({
  prepareBotShare: prepare,
  settleBotShare: async (call: Promise<unknown>) => ({ ok: true, value: await call })
}))

afterEach(cleanup)

it('builds a publish retry from what the owner changed while publishing', async () => {
  prepare.mockResolvedValue({
    candidate: {
      available: { skills: [], tools: [], schedules: [], eventSuggestions: [], memory: [] }
    }
  })
  const bot = { id: 'b1', hostId: 'local' } as const
  const { result } = renderHook(() => useBotShareCandidate(bot, 'defaults'))
  await act(async () => void (await result.current.select({ memory: ['tides'] })))

  const pressed = result.current
  await act(async () => void (await result.current.select({ memory: [] })))
  act(() => result.current.setNote('Ask Mina'))
  await act(async () => void (await pressed.select({}, { setupNote: '' })))

  expect(prepare.mock.lastCall?.[1]).toEqual({ memory: [] })
  expect(result.current.selection).toEqual({ memory: [] })
  expect(pressed.latestNote()).toBe('Ask Mina')
})
