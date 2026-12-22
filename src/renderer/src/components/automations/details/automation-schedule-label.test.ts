import { describe, expect, it } from 'vitest'
import {
  sameAutomationTimeZone,
  viewerTimeZone,
  withScheduleZone
} from './automation-schedule-label'

describe('withScheduleZone', () => {
  it("appends a zone that is genuinely not the viewer's", () => {
    expect(withScheduleZone('Daily at 9:00 AM', 'America/Chicago')).toBe(
      'Daily at 9:00 AM · America/Chicago'
    )
  })

  it("reads a saved Etc/UTC as the viewer's own clock when this machine runs UTC", () => {
    const viewer = viewerTimeZone()
    const saved = sameAutomationTimeZone(viewer, 'UTC') ? 'Etc/UTC' : viewer
    expect(withScheduleZone('Daily at 9:00 AM', saved)).toBe('Daily at 9:00 AM')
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

  it('answers false, not a throw, for an identifier the platform cannot resolve', () => {
    expect(sameAutomationTimeZone('Mars/Olympus', viewerTimeZone())).toBe(false)
  })
})
