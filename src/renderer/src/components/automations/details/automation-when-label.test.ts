import { describe, expect, it } from 'vitest'
import { EVENT_ONLY_SCHEDULE } from '../../../../../shared/automation-event-triggers'
import type { Automation } from '../../../../../shared/automations/automation-definition'
import { formatAutomationNextRun } from '../automation-page-parts'
import { makeAutomation } from '../automations-page-fixtures'
import { automationNextRunDisplay } from './automation-when-label'

const NOW = Date.UTC(2026, 10, 27, 6, 10)
const MINUTE = 60 * 1000
const HOUR = 60 * MINUTE

describe('automationNextRunDisplay', () => {
  it.each<[string, Partial<Automation>, string, number | null]>([
    ['overdue: due, keeping its time', { nextRunAt: NOW - 20 * HOUR }, 'Due', NOW - 20 * HOUR],
    ['in its start window: now', { nextRunAt: NOW - 2 * MINUTE }, 'now', NOW - 2 * MINUTE],
    ['future: countdown', { nextRunAt: NOW + 3 * HOUR }, 'in 3h', NOW + 3 * HOUR],
    ['paused', { enabled: false, nextRunAt: NOW - 20 * HOUR }, 'Paused', null],
    ['event-only', { ...EVENT_ONLY_SCHEDULE, nextRunAt: NOW - 20 * HOUR }, 'Runs on events', null],
    ['no saved next run', { nextRunAt: 0 }, 'Never', null]
  ])('%s', (_name, overrides, label, scheduledAt) => {
    expect(automationNextRunDisplay(makeAutomation(overrides), NOW, undefined, 'en')).toEqual({
      label,
      scheduledAt
    })
  })

  it('shows a passed time as due in the compact form other hosts use', () => {
    expect(formatAutomationNextRun(NOW - 20 * HOUR, NOW, undefined, 'en')).toBe('Due')
    expect(formatAutomationNextRun(NOW - 30 * 1000, NOW, undefined, 'en')).toBe('now')
  })
})
