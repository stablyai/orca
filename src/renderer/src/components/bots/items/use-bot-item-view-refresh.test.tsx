// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { makeTestBotItem } from '#shared/bots/items/bot-item.test-fixture'
import type { BotItem, BotItemEvent } from '#shared/bots/items/bot-items'
import { useBotItemView } from './use-bot-item-view'

type Page = { item: BotItem; events: BotItemEvent[]; earlierCursor: string | null }
const showBotItem = vi.hoisted(() =>
  vi.fn<
    (
      bot: { id: string },
      uid: string,
      page: { before?: string },
      signal?: AbortSignal
    ) => Promise<Page>
  >()
)
vi.mock('./list/use-bot-items', () => ({ showBotItem }))

afterEach(cleanup)

const bot = { id: 'agent', hostId: 'local' } as const

it("keeps a read item's links and open question when a newer list row leaves them out", async () => {
  const link = { kind: 'url', ref: 'https://example.com/hall' } as const
  const asked = { actor: { kind: 'orca', why: 'test' }, at: 5 } as const
  const read = makeTestBotItem(20, { status: 'needs_you', waitingAsk: 'e3', links: [link] })
  showBotItem
    .mockReset()
    .mockResolvedValueOnce({ item: read, events: [], earlierCursor: null })
    .mockReturnValue(new Promise(() => {}))
  const row = makeTestBotItem(20, {
    status: 'needs_you',
    question: { eventId: 'e5', text: 'Any news?', asked },
    lastEventId: 'e20'
  })
  const { result, rerender } = renderHook(
    (listed: BotItem) => useBotItemView(bot, read.uid, listed),
    {
      initialProps: read
    }
  )
  await act(async () => {})
  rerender(row)
  expect(result.current.item).toMatchObject({ waitingAsk: 'e3', links: [link] })
})

it('aborts in-flight showBotItem on item switch, retry, and unmount without flashing failed or overwriting newer item', async () => {
  const signals: (AbortSignal | undefined)[] = []
  const itemA = makeTestBotItem(31)
  const itemB = makeTestBotItem(32)
  const deferredA = Promise.withResolvers<Page>()
  const deferredB = Promise.withResolvers<Page>()
  const deferredRetry = Promise.withResolvers<Page>()

  showBotItem.mockReset().mockImplementation((_bot, uid, _page, signal) => {
    signals.push(signal)
    if (uid === itemA.uid) {
      return deferredA.promise
    }
    return signals.length === 2 ? deferredB.promise : deferredRetry.promise
  })

  const { result, rerender, unmount } = renderHook(
    ({ uid, listed }: { uid: string; listed: BotItem }) => useBotItemView(bot, uid, listed),
    { initialProps: { uid: itemA.uid, listed: itemA } }
  )
  await act(async () => {})
  expect(signals[0]?.aborted).toBe(false)

  // Switch item -> aborts first read cleanly, never flashes error or overwrites itemB.
  rerender({ uid: itemB.uid, listed: itemB })
  await act(async () => {})
  expect(signals[0]?.aborted).toBe(true)
  expect(signals[1]?.aborted).toBe(false)

  const abortErr = Object.assign(new Error('Runtime request aborted'), { name: 'AbortError' })
  deferredA.reject(abortErr)
  await act(async () => {})
  expect(result.current.failed).toBe(false)

  // Explicit retry aborts current read and starts a fresh one.
  act(() => result.current.retry())
  await act(async () => {})
  expect(signals[1]?.aborted).toBe(true)
  expect(signals[2]?.aborted).toBe(false)

  deferredRetry.resolve({ item: itemB, events: [], earlierCursor: null })
  await act(async () => {})
  expect(result.current.failed).toBe(false)
  expect(result.current.item?.uid).toBe(itemB.uid)

  // Unmount aborts the active effect's signal.
  unmount()
  expect(signals[2]?.aborted).toBe(true)
})
