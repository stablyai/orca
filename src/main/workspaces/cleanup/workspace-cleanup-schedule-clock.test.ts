import { afterEach, expect, it, vi } from 'vitest'
import {
  getRuntimeDesktopSurface,
  setRuntimeDesktopSurface
} from '../../runtime/construction/runtime-desktop-surface'
import { WorkspaceCleanupScheduleClock } from './workspace-cleanup-schedule-clock'

afterEach(() => {
  setRuntimeDesktopSurface(null)
  vi.useRealTimers()
})

it('holds a missed daily cleanup until idle is proven, then runs once and schedules the next day', async () => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date(2026, 11, 3, 9))
  setRuntimeDesktopSurface(null)
  let runs = 0
  let idle = false
  const clock = new WorkspaceCleanupScheduleClock({
    readSchedule: () => ({
      mode: 'daily',
      dailyTime: '03:00',
      onlyWhenIdle: true,
      idleMinutes: 10
    }),
    readLastFinishedAt: async () => new Date(2026, 11, 1, 4).getTime(),
    hasWork: () => true,
    hasWorkspaceRules: () => true,
    chatHistoryDueAt: () => 0,
    run: async () => {
      runs++
      clock.finished(Date.now())
    }
  })
  try {
    await clock.start()
    await vi.advanceTimersByTimeAsync(120_000)
    expect(clock.status().waitingFor).toBe('idle-unavailable')
    expect(runs).toBe(0)
    setRuntimeDesktopSurface({
      ...getRuntimeDesktopSurface(),
      isIdleForWorkspaceCleanup: () => idle
    })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(clock.status().waitingFor).toBe('idle')
    expect(runs).toBe(0)
    idle = true
    await vi.advanceTimersByTimeAsync(60_000)
    expect(runs).toBe(1)
    expect(clock.status().nextRunAt).toBe(new Date(2026, 11, 4, 3).getTime())
    await vi.advanceTimersByTimeAsync(60 * 60_000)
    expect(runs).toBe(1)
  } finally {
    clock.stop()
  }
})

it('backs off a failed startup pass and consumes a successful no-op retry', async () => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date(2026, 11, 3, 9))
  let runs = 0
  const clock = new WorkspaceCleanupScheduleClock({
    readSchedule: () => ({ mode: 'startup' }),
    readLastFinishedAt: async () => 0,
    hasWork: () => true,
    hasWorkspaceRules: () => true,
    chatHistoryDueAt: () => 0,
    run: async () => {
      if (++runs === 1) {
        throw new Error('Temporary host failure')
      }
    }
  })
  const error = vi.spyOn(console, 'error').mockImplementation(() => {})
  try {
    await clock.start()
    await vi.advanceTimersByTimeAsync(120_000)
    expect(runs).toBe(1)
    expect(clock.status().nextRunAt).toBe(new Date(2026, 11, 3, 9, 3).getTime())
    await vi.advanceTimersByTimeAsync(59_999)
    expect(runs).toBe(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(runs).toBe(2)
    expect(clock.status().nextRunAt).toBeNull()
    await vi.advanceTimersByTimeAsync(60 * 60_000)
    expect(runs).toBe(2)
  } finally {
    error.mockRestore()
    clock.stop()
  }
})
