// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { makeTestBotItem } from '../../../../../shared/bots/bot-item.test-fixture'
import type { BotItem } from '../../../../../shared/bots/bot-items'
import { rereadBotItemView, useBotItemView } from './use-bot-item-view'

type Page = { item: BotItem; events: []; earlierCursor: null }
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
