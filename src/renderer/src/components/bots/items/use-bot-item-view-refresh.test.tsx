// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { makeTestBotItem } from '../../../../../shared/bots/items/bot-item.test-fixture'
import type { BotItem, BotItemEvent } from '../../../../../shared/bots/items/bot-items'
import { useBotItemView } from './use-bot-item-view'

type Page = { item: BotItem; events: BotItemEvent[]; earlierCursor: string | null }
const showBotItem = vi.hoisted(() =>
  vi.fn<(bot: { id: string }, uid: string, page: { before?: string }) => Promise<Page>>()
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
