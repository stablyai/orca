// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { BotItem } from '../../../../../shared/bots/bot-items'
import { useBotItemView } from './use-bot-item-view'

const host = vi.hoisted(() => ({ call: vi.fn() }))
vi.mock('@/lib/bot-hosts', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  callBotRpc: host.call
}))

const NOW = 1_800_000_000_000
const bot = { id: 'agent', hostId: 'local' } as const

const listed: BotItem = {
  uid: 'stuck-item',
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
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  host.call.mockReset()
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

// A read that never answers (a stuck remote host) must end in Retry, never in an Activity left empty.
it('fails a read the host never answers and reads again on retry', async () => {
  host.call.mockReturnValue(new Promise(() => {}))
  const hook = renderHook(() => useBotItemView(bot, listed.uid, listed))
  expect(hook.result.current.eventsRead).toBe(false)

  await act(() => vi.advanceTimersByTimeAsync(60_000))
  expect(hook.result.current.failed).toBe(true)
  expect(hook.result.current.eventsRead).toBe(false)

  host.call.mockResolvedValue({ item: listed, events: [] })
  await act(async () => hook.result.current.retry())
  await act(() => vi.advanceTimersByTimeAsync(0))
  expect(hook.result.current.failed).toBe(false)
  expect(hook.result.current.eventsRead).toBe(true)
})
