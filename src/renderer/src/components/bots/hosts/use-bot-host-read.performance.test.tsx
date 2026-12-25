// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { emitBotsChangedWindowEvent } from '@/lib/bots-changed-window-event'
import { makeTestBot } from '../../../../../shared/bots/bot.test-fixture'
import { createBotHostRead, useBotHostRead } from './use-bot-host-read'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

// #57100: an aged unread item must not keep paired refreshes running after Activity closes.
it('keeps an unread-mark reader idle after Activity closes and still reads on item notices', async () => {
  vi.useFakeTimers()
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
  const bot = makeTestBot({
    handedPairedWorkspaces: [{ environmentId: 'paired', worktreeId: 'w1' }]
  })
  let reads = 0
  const read = createBotHostRead<number>(
    'bots.items.list',
    () => 0,
    'test read failed',
    ['items'],
    0,
    false,
    {
      partsOf: () => null,
      maxParts: 1,
      load: async () => ++reads
    }
  )

  const activity = renderHook(() => useBotHostRead(read, bot))
  const rail = renderHook(() => useBotHostRead(read, bot, undefined, undefined, false))
  await act(() => vi.advanceTimersByTimeAsync(0))
  expect(rail.result.current).toBe(1)

  await act(() => vi.advanceTimersByTimeAsync(15_000))
  expect(rail.result.current).toBe(2)
  activity.unmount()
  await act(() => vi.advanceTimersByTimeAsync(120_000))
  expect(reads).toBe(2)

  await act(async () => {
    emitBotsChangedWindowEvent('local', { botIds: [bot.id], kinds: ['items'] })
  })
  expect(rail.result.current).toBe(3)
})
