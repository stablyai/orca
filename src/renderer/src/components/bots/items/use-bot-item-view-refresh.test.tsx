// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { makeTestBotItem } from '../../../../../shared/bots/bot-item.test-fixture'
import type { BotItem, BotItemEvent } from '../../../../../shared/bots/bot-items'
import { rereadBotItemView, useBotItemView } from './use-bot-item-view'

type Page = { item: BotItem; events: BotItemEvent[]; earlierCursor: string | null }
const showBotItem = vi.hoisted(() => vi.fn<() => Promise<Page>>())
vi.mock('./use-bot-items', () => ({ showBotItem }))

afterEach(cleanup)

const bot = { id: 'agent', hostId: 'local' } as const

it('stays unrefreshed while a change that arrived during the first read is still being read', async () => {
  const reads: ((page: Page) => void)[] = []
  showBotItem.mockImplementation(() => new Promise((resolve) => reads.push(resolve)))
  const page = (title: string): Page => ({
    item: makeTestBotItem(1, { uid: 'queued-read', title }),
    events: [],
    earlierCursor: null
  })
  const { result } = renderHook(() => useBotItemView(bot, 'queued-read'))
  expect(reads).toHaveLength(1)
  // A new ask lands on the host while the first read is out.
  rereadBotItemView(bot, 'queued-read')
  await act(async () => reads[0]!(page('Before the ask')))
  expect(result.current.item?.title).toBe('Before the ask')
  expect(result.current.refreshed).toBe(false)
  expect(reads).toHaveLength(2)
  await act(async () => reads[1]!(page('After the ask')))
  expect(result.current.item?.title).toBe('After the ask')
  expect(result.current.refreshed).toBe(true)
})

it('keeps detail and merges an earlier page that lands during reassignment', async () => {
  const item = makeTestBotItem(2, {
    owner: { botId: bot.id, name: null },
    description: 'Description',
    doneMeans: 'Reviewed',
    closeNote: 'Delivered'
  })
  const listed = makeTestBotItem(2, { owner: { botId: 'next', name: 'Next' } })
  const event = (id: string): BotItemEvent => ({
    id,
    kind: 'commented',
    actor: { kind: 'owner' },
    data: {},
    at: 0
  })
  const first = Promise.withResolvers<Page>()
  const earlier = Promise.withResolvers<Page>()
  const refresh = Promise.withResolvers<Page>()
  showBotItem
    .mockReturnValueOnce(first.promise)
    .mockReturnValueOnce(earlier.promise)
    .mockReturnValueOnce(refresh.promise)
  const { result, rerender } = renderHook(
    (row) => useBotItemView({ ...bot, id: row.owner.botId }, row.uid, row),
    { initialProps: makeTestBotItem(2, { owner: item.owner }) }
  )
  await act(async () => first.resolve({ item, events: [event('e2')], earlierCursor: 'e2' }))
  act(() => result.current.loadEarlier())
  rerender(listed)
  await act(async () => earlier.resolve({ item, events: [event('e1')], earlierCursor: null }))
  expect(result.current.item).toEqual({ ...item, owner: listed.owner })
  expect(result.current.hasEarlier).toBe(false)
  await act(async () =>
    refresh.resolve({ item: listed, events: [event('e3')], earlierCursor: null })
  )
  expect(result.current.item).toEqual(listed)
  expect(result.current.events.map((entry) => entry.id)).toEqual(['e1', 'e2', 'e3'])
})
