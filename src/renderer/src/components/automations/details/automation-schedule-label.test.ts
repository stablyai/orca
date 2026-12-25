import { describe, expect, it } from 'vitest'
import {
  sameAutomationTimeZone,
  viewerTimeZone,
  withScheduleZone
} from './automation-schedule-label'

/** Pins the viewer's zone for the test and restores the host's afterward. */
function withViewerTimeZone<T>(zone: string, run: () => T): T {
  const previous = process.env.TZ
  process.env.TZ = zone
  try {
    return run()
  } finally {
    if (previous === undefined) {
      delete process.env.TZ
    } else {
      process.env.TZ = previous
    }
  }
}

describe('withScheduleZone', () => {
  it("appends a zone that is genuinely not the viewer's", () => {
    withViewerTimeZone('America/Chicago', () => {
      expect(withScheduleZone('Daily at 9:00 AM', 'America/Chicago')).toBe('Daily at 9:00 AM')
      expect(withScheduleZone('Daily at 9:00 AM', 'Asia/Shanghai')).toBe(
        'Daily at 9:00 AM · Asia/Shanghai'
      )
    })
  })

  it("reads a saved Etc/UTC as the viewer's own clock under a UTC viewer", () => {
    withViewerTimeZone('UTC', () => {
      expect(withScheduleZone('Daily at 9:00 AM', 'Etc/UTC')).toBe('Daily at 9:00 AM')
    })
  })

  it("keeps the label bare for the viewer's own identifier", () => {
    expect(withScheduleZone('Daily at 9:00 AM', viewerTimeZone())).toBe('Daily at 9:00 AM')
  })

  it('leaves no zone out of the comparison', () => {
    expect(withScheduleZone('Daily at 9:00 AM', undefined)).toBe('Daily at 9:00 AM')
  })
})

describe('sameAutomationTimeZone', () => {
  it('aliases identifiers the platform resolves to one zone', () => {
    expect(sameAutomationTimeZone('UTC', 'Etc/UTC')).toBe(true)
    expect(sameAutomationTimeZone('Etc/UTC', 'UTC')).toBe(true)
  })

  it('separates genuinely different zones', () => {
    expect(sameAutomationTimeZone('UTC', 'America/Chicago')).toBe(false)
    expect(sameAutomationTimeZone('America/Chicago', 'America/New_York')).toBe(false)
  })

  it('does not collapse zones whose offset rules diverge mid-year', () => {
    expect(sameAutomationTimeZone('Africa/Casablanca', 'Africa/Algiers')).toBe(false)
  })

  it('does not collapse zones with a short upcoming divergence', () => {
    // Beirut and Jerusalem match across most of the year, but Jerusalem switches
    // to summer time about 48 hours before Beirut each spring.
    expect(sameAutomationTimeZone('Asia/Beirut', 'Asia/Jerusalem')).toBe(false)
  })

  it('answers false, not a throw, for an identifier the platform cannot resolve', () => {
    expect(sameAutomationTimeZone('Mars/Olympus', viewerTimeZone())).toBe(false)
  })
})
