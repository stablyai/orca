import { describe, expect, it } from 'vitest'
import { usageLimitOutcome } from '../runner/orca/usage-limit-message'
import { activeUsagePause, readUsagePause, usageLimitPause } from './usage-limit'

describe('usage-limit pause round trip', () => {
  // 14:00 in Madrid (UTC+1), on an engine machine whose own zone must not matter.
  const now = new Date('2026-01-10T13:00:00.000Z')
  const pauseFor = (message: string, hostZone?: string): string => {
    const outcome = usageLimitOutcome(message, now, hostZone)
    if (outcome?.kind !== 'usage-limit') {
      throw new Error('not a usage limit')
    }
    return usageLimitPause(outcome.resetsAt, now, outcome.resetZone)
  }

  it.each([
    [
      "You've hit your limit · resets 3pm (Europe/Madrid)",
      undefined,
      'subscription usage limit until 2026-01-10T14:00:00.000Z (2026-01-10 15:00 Europe/Madrid)',
      { until: '2026-01-10T14:00:00.000Z', zone: 'Europe/Madrid' }
    ],
    [
      "You've hit your limit · resets 3pm",
      'Asia/Tokyo',
      'subscription usage limit until 2026-01-11T06:00:00.000Z (2026-01-11 15:00 Asia/Tokyo)',
      { until: '2026-01-11T06:00:00.000Z', zone: 'Asia/Tokyo' }
    ],
    [
      'Claude AI usage limit reached|1768057200',
      'America/New_York',
      'subscription usage limit until 2026-01-10T15:00:00.000Z (2026-01-10 10:00 America/New_York)',
      { until: '2026-01-10T15:00:00.000Z', zone: 'America/New_York' }
    ],
    [
      "You've hit your limit · resets 3pm (UTC)",
      'Asia/Tokyo',
      'subscription usage limit until 2026-01-10T15:00:00.000Z (2026-01-10 15:00 UTC)',
      { until: '2026-01-10T15:00:00.000Z', zone: 'UTC' }
    ]
  ])('%s (host %s)', (message, hostZone, pause, read) => {
    expect(pauseFor(message, hostZone)).toBe(pause)
    expect(readUsagePause(pause)).toEqual(read)
    expect(activeUsagePause(pause, now)).toBe(pause)
    expect(activeUsagePause(pause, new Date(Date.parse(read.until) + 1))).toBeNull()
  })

  it('still reads a pause written without a zone, and nothing else', () => {
    const legacy = 'subscription usage limit until 2026-01-10T14:00:00.000Z'
    expect(readUsagePause(legacy)).toEqual({ until: '2026-01-10T14:00:00.000Z' })
    expect(readUsagePause('low disk space')).toBeNull()
    expect(readUsagePause('subscription usage limit until soon')).toBeNull()
  })
})
