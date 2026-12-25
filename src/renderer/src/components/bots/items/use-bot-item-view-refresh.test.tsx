// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { makeTestBotItem } from '../../../../../shared/bots/bot-item.test-fixture'
import type { BotItem, BotItemEvent } from '../../../../../shared/bots/bot-items'
import { rereadBotItemView, useBotItemView } from './use-bot-item-view'

type Page = { item: BotItem; events: BotItemEvent[]; earlierCursor: string | null }
const showBotItem = vi.hoisted(() =>
  vi.fn<(bot: { id: string }, uid: string, page: { before?: string }) => Promise<Page>>()
)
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

async function startEarlierRead(number: number) {
  const item = makeTestBotItem(number, {
    owner: { botId: bot.id, name: null },
    description: 'Description',
    doneMeans: 'Reviewed',
    closeNote: 'Delivered'
  })
  const listed = makeTestBotItem(number, { owner: { botId: 'next', name: 'Next' } })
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
    { initialProps: makeTestBotItem(number, { owner: item.owner }) }
  )
  await act(async () => first.resolve({ item, events: [event('e2')], earlierCursor: 'e2' }))
  act(() => result.current.loadEarlier())
  return { item, listed, event, earlier, refresh, result, reassign: () => rerender(listed) }
}

it('keeps detail and merges an earlier page that lands during reassignment', async () => {
  const { item, listed, event, earlier, refresh, result, reassign } = await startEarlierRead(2)
  reassign()
  await act(async () => earlier.resolve({ item, events: [event('e1')], earlierCursor: null }))
  expect(result.current.item).toEqual({ ...item, owner: listed.owner })
  expect(result.current.hasEarlier).toBe(false)
  await act(async () =>
    refresh.resolve({ item: listed, events: [event('e3')], earlierCursor: null })
  )
  expect(result.current.item).toEqual(listed)
  expect(result.current.events.map((entry) => entry.id)).toEqual(['e1', 'e2', 'e3'])
})

it.each([
  [3, 'before', true],
  [4, 'before', false],
  [5, 'after', true],
  [6, 'after', false]
] as const)(
  'retries earlier activity for item %i rejected %s reassignment (retry fails: %s)',
  async (number, when, fails) => {
    const { listed, event, earlier, refresh, result, reassign } = await startEarlierRead(number)
    if (fails) {
      showBotItem.mockRejectedValueOnce(new Error('Earlier activity unavailable'))
    }
    showBotItem.mockImplementationOnce(async ({ id }, uid, { before }) => {
      if (id !== 'next' || uid !== listed.uid || before !== 'e2') {
        throw new Error('Wrong owner or cursor')
      }
      return { item: listed, events: [event('e1')], earlierCursor: null }
    })
    if (when === 'after') {
      reassign()
    }
    await act(async () => earlier.reject(new Error('Reassigned')))
    if (when === 'before') {
      expect(result.current.failed).toBe(true)
      reassign()
    }
    await act(async () => refresh.resolve({ item: listed, events: [], earlierCursor: null }))
    if (fails) {
      expect(result.current.failed).toBe(true)
      expect(result.current.hasEarlier).toBe(true)
      await act(async () => result.current.retry())
    }
    expect(result.current.failed).toBe(false)
    expect(result.current.events.map((entry) => entry.id)).toEqual(['e1', 'e2'])
  }
)

const comment = (id: string, kind: 'owner' | 'bot' = 'owner'): BotItemEvent => ({
  id,
  kind: 'commented',
  actor: kind === 'owner' ? { kind } : { kind, botId: bot.id, chatId: 'chat-home' },
  data: { text: id },
  at: 0
})
const asking = (number: number, eventId: string, lastEventId: string): BotItem =>
  makeTestBotItem(number, {
    status: 'needs_you',
    lastEventId,
    question: {
      eventId,
      asked: { actor: { kind: 'bot', botId: 'asker', chatId: 'its-chat' }, at: 500 },
      text: 'Which hall?\n   - North',
      decisions: [{ question: 'Which hall?', replies: [{ label: 'North', recommended: false }] }]
    }
  })
const ids = (events: readonly BotItemEvent[]): string[] => events.map((event) => event.id)

it("shows the list row's question until the item's own read lands", async () => {
  const first = Promise.withResolvers<Page>()
  showBotItem.mockReset().mockReturnValue(first.promise)
  const row = asking(20, 'e5', 'e6')
  const { result } = renderHook(() => useBotItemView(bot, row.uid, row))
  expect(ids(result.current.events)).toEqual(['e5'])
  // Who asked it and when, not whose the item is now or when it last changed.
  expect(result.current.events[0]).toMatchObject({ actor: { botId: 'asker' }, at: 500 })
  expect(result.current.eventsRead).toBe(false)
  // Answered meanwhile: the read knows more than the row, so the old question is gone at once.
  const item = { ...row, status: 'working' as const, question: null, lastEventId: 'e8' }
  const events = [comment('e5', 'bot'), comment('e7')]
  await act(async () => first.resolve({ item, events, earlierCursor: null }))
  expect(result.current.item?.status).toBe('working')
  expect(ids(result.current.events)).toEqual(['e5', 'e7'])
})

it('adds a newer question to a kept read without skipping what came between', async () => {
  const before = makeTestBotItem(21, { lastEventId: 'e2' })
  showBotItem
    .mockReset()
    .mockResolvedValueOnce({ item: before, events: [comment('e2')], earlierCursor: null })
  const opened = renderHook(() => useBotItemView(bot, before.uid, before))
  await act(async () => {})
  opened.unmount()

  const next = Promise.withResolvers<Page>()
  showBotItem.mockReturnValueOnce(next.promise)
  const row = asking(21, 'e5', 'e6')
  const { result } = renderHook(() => useBotItemView(bot, row.uid, row))
  expect(result.current.item?.status).toBe('needs_you')
  expect(ids(result.current.events)).toEqual(['e2', 'e5'])
  expect(showBotItem).toHaveBeenLastCalledWith(expect.anything(), row.uid, { after: 'e2' })
  const events = [comment('e4'), comment('e5', 'bot')]
  await act(async () => next.resolve({ item: row, events, earlierCursor: null }))
  expect(ids(result.current.events)).toEqual(['e2', 'e4', 'e5'])
})

it("waits for the read when an older host's row leaves out who asked and when", () => {
  showBotItem.mockReset().mockReturnValue(new Promise(() => {}))
  const row = asking(22, 'e5', 'e6')
  const { asked: _asked, ...question } = row.question!
  const { result } = renderHook(() => useBotItemView(bot, row.uid, { ...row, question }))
  expect(result.current.events).toEqual([])
})
