import { afterEach, expect, it, vi } from 'vitest'
import { BotItemsStore } from './bot-items-store'

afterEach(() => {
  vi.useRealTimers()
})

it('lists oldest change first when asked, and reads on toward newer rows from a cursor', () => {
  vi.useFakeTimers()
  const store = BotItemsStore.open(':memory:')
  const actor = { kind: 'bot' as const, botId: 'bot', chatId: 'home' }
  for (const [at, title] of [
    [3_000, 'newest'],
    [1_000, 'oldest'],
    [2_000, 'middle']
  ] as const) {
    vi.setSystemTime(at)
    store.add(
      {
        ownerBotId: 'bot',
        chatId: 'home',
        source: { kind: 'home', title: null },
        title,
        status: 'working',
        links: []
      },
      actor
    )
  }
  const titles = (query: Partial<Parameters<BotItemsStore['list']>[0]>) =>
    store
      .list({ botId: 'bot', statuses: ['working'], limit: 2, ...query })
      .items.map(({ title }) => title)
  expect(titles({})).toEqual(['newest', 'middle'])
  expect(titles({ oldestFirst: true })).toEqual(['oldest', 'middle'])
  const [, middle] = store.list({
    botId: 'bot',
    statuses: ['working'],
    limit: 2,
    oldestFirst: true
  }).items
  expect(
    titles({ oldestFirst: true, cursor: { at: middle!.lastActivityAt, number: middle!.number } })
  ).toEqual(['newest'])
  store.dispose()
})
