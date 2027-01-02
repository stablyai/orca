// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { makeTestBotItem } from '#shared/bots/items/bot-item.test-fixture'
import type { BotItem, BotItemEvent } from '#shared/bots/items/bot-items'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import { useBotItemView } from './use-bot-item-view'

type Page = { item: BotItem; events: BotItemEvent[]; earlierCursor: string | null }
const showBotItem = vi.hoisted(() =>
  vi.fn<(bot: { id: string }, uid: string, page: { before?: string }) => Promise<Page>>()
)
vi.mock('./list/use-bot-items', () => ({ showBotItem }))

afterEach(cleanup)

const refusal = (message: string): RuntimeRpcCallError =>
  new RuntimeRpcCallError({
    id: 'rpc-1',
    ok: false,
    error: { code: 'invalid_argument', message },
    _meta: { runtimeId: 'r1' }
  })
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

it('keeps a failed read and its reason up while Retry reads again, then recovers', async () => {
  const item = makeTestBotItem(21)
  const page = { item, events: [], earlierCursor: null }
  const second = Promise.withResolvers<Page>()
  showBotItem
    .mockReset()
    .mockRejectedValueOnce(refusal('No answer yet.'))
    .mockReturnValueOnce(second.promise)
    .mockResolvedValue(page)
  const { result } = renderHook(() => useBotItemView(bot, item.uid, item))
  await act(async () => {})
  expect(result.current).toMatchObject({
    failed: true,
    failedReason: 'No answer yet.',
    retrying: false
  })
  await act(async () => result.current.retry())
  expect(result.current).toMatchObject({ failed: true, eventsRead: false, retrying: true })
  await act(async () => second.reject(refusal('Still no answer.')))
  expect(result.current).toMatchObject({
    failed: true,
    failedReason: 'Still no answer.',
    retrying: false
  })
  await act(async () => result.current.retry())
  expect(result.current).toMatchObject({ failed: false, eventsRead: true, retrying: false })
})

it('keeps a failed Show earlier up while Retry reads again, then recovers', async () => {
  const item = makeTestBotItem(22)
  const stale = Promise.withResolvers<Page>()
  const second = Promise.withResolvers<Page>()
  const again = Promise.withResolvers<Page>()
  showBotItem
    .mockReset()
    .mockResolvedValueOnce({ item, events: [], earlierCursor: 'e5' })
    .mockReturnValueOnce(stale.promise)
    .mockReturnValueOnce(second.promise)
    .mockReturnValueOnce(again.promise)
  const { result } = renderHook(() => useBotItemView(bot, item.uid, item))
  await act(async () => {})
  await act(async () => result.current.loadEarlier())
  await act(async () => result.current.loadEarlier())
  await act(async () => stale.reject(refusal('Stale failure.')))
  expect(result.current).toMatchObject({ earlierFailed: false, loadingEarlier: true })
  await act(async () => second.reject(refusal('No answer yet.')))
  expect(result.current).toMatchObject({
    earlierFailed: true,
    earlierFailedReason: 'No answer yet.',
    loadingEarlier: false
  })
  await act(async () => result.current.loadEarlier())
  expect(result.current).toMatchObject({ earlierFailed: true, loadingEarlier: true })
  await act(async () => again.resolve({ item, events: [], earlierCursor: null }))
  expect(result.current).toMatchObject({
    earlierFailed: false,
    loadingEarlier: false,
    hasEarlier: false
  })
})
