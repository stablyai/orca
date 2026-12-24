import { expect, it, vi } from 'vitest'
import { createJiraOAuthScheduler } from './oauth-scheduler'

it('wakes only for scheduled expiry and cancels removal and the retired owner', async () => {
  vi.useFakeTimers()
  try {
    const calls: string[] = []
    const schedule = createJiraOAuthScheduler(async (id) => {
      calls.push(id)
      return Date.now() + 5000
    })
    const stop = schedule.start(async () => {})
    await vi.advanceTimersByTimeAsync(60_000)
    schedule.set('work', Date.now() + 10_000)
    schedule.set('personal', Date.now() + 5000)
    schedule.set('personal', null)
    await vi.advanceTimersByTimeAsync(9999)
    expect(calls).toEqual([])
    await vi.advanceTimersByTimeAsync(1)
    expect(calls).toEqual(['work'])
    stop()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(calls).toEqual(['work'])
  } finally {
    vi.useRealTimers()
  }
})
