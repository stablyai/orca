// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { BotItem } from '../../../../../shared/bots/bot-items'
import { rereadBotItemView, useBotItemView } from './use-bot-item-view'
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

// A change after the deadline is read by a call sent after it: the stuck read neither blocks it nor answers it.
it('reads a change after the deadline fresh while the stuck read is still out', async () => {
  const item = listed('changed-while-stuck')
  let answerStuck: (show: unknown) => void = () => {}
  host.call
    .mockReturnValueOnce(new Promise((resolve) => (answerStuck = resolve)))
    .mockResolvedValue({ item: { ...item, title: 'Changed' }, events: [] })
  const hook = renderHook(() => useBotItemView(bot, item.uid, item))
  await act(() => vi.advanceTimersByTimeAsync(ITEM_READ_DEADLINE_MS))
  expect(hook.result.current.failed).toBe(true)

  await act(async () => rereadBotItemView(bot, item.uid))
  expect(hook.result.current.failed).toBe(false)
  expect(hook.result.current.item?.title).toBe('Changed')

  await act(async () => answerStuck({ item, events: [] }))
  expect(hook.result.current.item?.title).toBe('Changed')
})

// Calls that never end hold their queue slot, so at most two go out per read; Retry still recovers.
it('keeps two calls out at most for reads that never end, and reads again once one ends', async () => {
  const item = listed('never-ends')
  const calls: { fail: (error: Error) => void }[] = []
  host.call.mockImplementation(
    () => new Promise((_resolve, reject) => calls.push({ fail: reject }))
  )
  const hook = renderHook(() => useBotItemView(bot, item.uid, item))
  for (let attempt = 0; attempt < 3; attempt++) {
    await act(() => vi.advanceTimersByTimeAsync(ITEM_READ_DEADLINE_MS))
    expect(hook.result.current.failed).toBe(true)
    await act(async () => hook.result.current.retry())
  }
  expect(calls).toHaveLength(2)

  host.call.mockResolvedValue({ item, events: [] })
  await act(async () => calls[0].fail(new Error('host gone')))
  expect(hook.result.current.failed).toBe(false)
  expect(hook.result.current.eventsRead).toBe(true)
  // Only the read still waited on sends; the ones past their deadline send nothing.
  expect(host.call).toHaveBeenCalledTimes(3)
})
