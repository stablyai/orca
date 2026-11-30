// Perf contract: restored mail after a restart started one delivery pass per owed mailbox at once, so a
// fleet's recovery admitted every pass together (#52857).

import { afterEach, expect, it, vi } from 'vitest'
import {
  RESTORED_MAIL_BATCH,
  RESTORED_MAIL_TICK_MS,
  RestoredMailRedrive,
  type RestoredChatAgent
} from './restored-mail-redrive'

afterEach(() => {
  vi.useRealTimers()
})

function recover(mailboxes: number, agent: (handle: string, asked: number) => RestoredChatAgent) {
  const asked = new Map<string, number>()
  const delivered: string[] = []
  let busiestTick = 0
  let tick = 0
  const redrive = new RestoredMailRedrive({
    agent: (handle) => {
      const count = (asked.get(handle) ?? 0) + 1
      asked.set(handle, count)
      return agent(handle, count)
    },
    deliver: (handle) => {
      delivered.push(handle)
      tick++
      busiestTick = Math.max(busiestTick, tick)
    },
    stopped: () => false,
    now: () => Date.now()
  })
  redrive.start(Array.from({ length: mailboxes }, (_, index) => `dispatch:${index}`))
  let timers = 0
  for (let step = 0; step < 10_000 && vi.getTimerCount() > 0; step++) {
    timers = Math.max(timers, vi.getTimerCount())
    tick = 0
    vi.advanceTimersToNextTimer()
  }
  return { delivered, busiestTick, timers, pending: redrive.pending, asked }
}

it('offers restored mail a few mailboxes per tick from one timer, at 100 and 1,000 mailboxes', () => {
  vi.useFakeTimers()
  for (const mailboxes of [100, 1_000]) {
    const run = recover(mailboxes, () => 'running')
    expect(run.delivered).toHaveLength(mailboxes)
    expect(run.busiestTick).toBeLessThanOrEqual(RESTORED_MAIL_BATCH)
    expect(run.timers).toBe(1)
    expect(run.pending).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
  }
  expect(RESTORED_MAIL_TICK_MS).toBeGreaterThan(0)
})

it('asks an unreconciled chat a few times, then drops it without delivering; a chat with no agent gets none', () => {
  vi.useFakeTimers()
  const run = recover(3, (handle, asked) =>
    handle === 'dispatch:0'
      ? asked < 3
        ? 'unknown'
        : 'running'
      : handle === 'dispatch:1'
        ? 'unknown'
        : 'none'
  )
  expect(run.delivered).toEqual(['dispatch:0'])
  expect(run.asked.get('dispatch:1')).toBe(4)
  expect(run.asked.get('dispatch:2')).toBe(1)
  expect(run.pending).toBe(0)
  expect(vi.getTimerCount()).toBe(0)
})
