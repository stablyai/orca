import { describe, expect, it } from 'vitest'
import { EVENT_ONLY_SCHEDULE } from '../../../../../shared/automation-event-triggers'
import { WAIT_EXPIRY_MS } from '../../../../../shared/automation-once'
import type { Automation } from '../../../../../shared/automations/automation-definition'
import { formatAutomationNextRun } from '../automation-page-parts'
import { makeAutomation } from '../automations-page-fixtures'
import { automationCadenceLabel, automationNextRunDisplay } from './automation-when-label'

const NOW = Date.UTC(2026, 10, 27, 6, 10)
const MINUTE = 60 * 1000
const HOUR = 60 * MINUTE
const WAIT_BOT: NonNullable<Automation['bot']> = {
  botId: 'b-ops',
  runsIn: 'chat',
  resultsTo: 'chat'
}

describe('automationNextRunDisplay', () => {
  it.each<[string, Partial<Automation>, string, number | null]>([
    ['overdue: due, keeping its time', { nextRunAt: NOW - 20 * HOUR }, 'Due', NOW - 20 * HOUR],
    ['in its start window: now', { nextRunAt: NOW - 2 * MINUTE }, 'now', NOW - 2 * MINUTE],
    ['future: countdown', { nextRunAt: NOW + 3 * HOUR }, 'in 3h', NOW + 3 * HOUR],
    ['paused', { enabled: false, nextRunAt: NOW - 20 * HOUR }, 'Paused', null],
    ['event-only', { ...EVENT_ONLY_SCHEDULE, nextRunAt: NOW - 20 * HOUR }, 'Runs on events', null],
    // A wait keeps the same unreachable schedule, but its own deadline is its next run.
    [
      'wait with a deadline',
      {
        ...EVENT_ONLY_SCHEDULE,
        nextRunAt: EVENT_ONLY_SCHEDULE.dtstart,
        once: { by: NOW + 3 * HOUR }
      },
      'in 3h',
      NOW + 3 * HOUR
    ],
    [
      'bot wait without a deadline: at its expiry',
      {
        ...EVENT_ONLY_SCHEDULE,
        nextRunAt: EVENT_ONLY_SCHEDULE.dtstart,
        bot: WAIT_BOT,
        once: {},
        createdAt: NOW + 3 * HOUR - WAIT_EXPIRY_MS
      },
      'in 3h',
      NOW + 3 * HOUR
    ],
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

describe('automationCadenceLabel', () => {
  const on: Automation['on'] = [
    { id: 'ci', source: 'github', event: 'ci_finished' },
    { id: 'merge', source: 'github', event: 'pr_merged' }
  ]

  it('reads a reminder wait as Once instead of its unreachable daily schedule', () => {
    const wait = makeAutomation({ ...EVENT_ONLY_SCHEDULE, bot: WAIT_BOT, once: { by: NOW } })
    expect(automationCadenceLabel(wait, undefined, 'en')).toBe('Once')
  })

  it('reads an event wait as Once, then the events it waits for', () => {
    const wait = makeAutomation({ ...EVENT_ONLY_SCHEDULE, bot: WAIT_BOT, once: {}, on })
    expect(automationCadenceLabel(wait, undefined, 'en')).toBe(
      'Once · When CI finishes · When a pull request merges'
    )
  })

  it('reads an events-only automation by its events alone', () => {
    const eventsOnly = makeAutomation({ ...EVENT_ONLY_SCHEDULE, bot: WAIT_BOT, on })
    expect(automationCadenceLabel(eventsOnly, undefined, 'en')).toBe(
      'When CI finishes · When a pull request merges'
    )
  })
})
