// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { BotItem } from '../../../../../shared/bots/bot-items'
import { useBotItemView } from './use-bot-item-view'
import { ITEM_READ_DEADLINE_MS } from './use-bot-items'

const host = vi.hoisted(() => ({ call: vi.fn() }))
vi.mock('@/lib/bot-hosts', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  callBotRpc: host.call
}))

const NOW = 1_800_000_000_000
const bot = { id: 'agent', hostId: 'local' } as const

// Item uids differ per test: the views' last-read cache and the stuck reads outlive a mount.
const listed = (uid: string): BotItem => ({
  uid,
  number: 1,
  owner: { botId: 'agent', name: null },
  title: 'Ship it',
  description: null,
  doneMeans: null,
  status: 'needs_you',
  chat: { id: 'chat', kind: 'home', title: null },
  madeBy: null,
  question: null,
  closeNote: null,
  wait: null,
  links: [],
  version: 1,
  lastEventId: 'e0',
  othersLastEventId: 'e0',
  snoozedUntil: null,
  lastActivityAt: NOW,
  createdAt: NOW,
  updatedAt: NOW,
  closedAt: null
})

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  host.call.mockReset()
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

// A read that never answers (a stuck remote host) must end in Retry, never in an Activity left empty.
it('fails a read the host never answers once its deadline passes', async () => {
  host.call.mockReturnValue(new Promise(() => {}))
  const item = listed('never-answers')
  const hook = renderHook(() => useBotItemView(bot, item.uid, item))

  await act(() => vi.advanceTimersByTimeAsync(ITEM_READ_DEADLINE_MS - 1))
  expect(hook.result.current.failed).toBe(false)
  await act(() => vi.advanceTimersByTimeAsync(1))
  expect(hook.result.current.failed).toBe(true)
  expect(hook.result.current.eventsRead).toBe(false)
})

// A retry while the stuck read is still out waits on it rather than taking another queue slot.
it('reads on retry through the stuck read once it answers', async () => {
  let answer: (show: unknown) => void = () => {}
  host.call
    .mockReturnValueOnce(new Promise((resolve) => (answer = resolve)))
    .mockReturnValue(new Promise(() => {}))
  const item = listed('answers-late')
  const hook = renderHook(() => useBotItemView(bot, item.uid, item))
  await act(() => vi.advanceTimersByTimeAsync(ITEM_READ_DEADLINE_MS))
  expect(hook.result.current.failed).toBe(true)

  await act(async () => hook.result.current.retry())
  await act(async () => answer({ item, events: [] }))
  expect(hook.result.current.failed).toBe(false)
  expect(hook.result.current.eventsRead).toBe(true)
})
