import { expect, it, vi } from 'vitest'
import { createUpdaterCollaborators } from '../updater-collaborators'
import { UpdateCheckMonitors } from './update-check-monitors'
import { UpdateCheckSchedule } from './update-check-schedule'

it('starts the next daily update check within 24 hours of correcting a fast clock', () => {
  const startup = Date.UTC(2026, 0, 1, 12)
  let lastCheckAt = Date.UTC(2026, 0, 1, 13)
  let enabled = false
  let checkStartedAt: number | null = null
  const settings = {
    areBackgroundChecksEnabled: () => enabled,
    lastCheckAt: () => lastCheckAt,
    saveLastCheckAt: () => {
      lastCheckAt = Date.now()
    }
  }
  const schedule = new UpdateCheckSchedule({
    settings,
    runBackgroundCheck: () => {
      checkStartedAt = Date.now()
      return true
    }
  })
  const monitors = new UpdateCheckMonitors({ ...createUpdaterCollaborators(), settings, schedule })

  vi.useFakeTimers({ now: startup })
  try {
    // Arm with checks off so the unrelated Electron nudge poll can be discarded before advancing.
    monitors.arm()
    vi.clearAllTimers()

    enabled = true
    monitors.arm()
    vi.advanceTimersByTime(25 * 60 * 60 * 1000)

    expect(checkStartedAt).toBe(Date.UTC(2026, 0, 2, 12))
  } finally {
    schedule.clear()
    vi.useRealTimers()
  }
})
