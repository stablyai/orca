import { describe, expect, it } from 'vitest'
import { parseClaudeLimits } from './quibo-claude-limits'

const NOW = Date.parse('2030-01-10T12:00:00Z')
const HOUR = 3_600_000

const reply = (readAgo: number | null, sessionReset: number, weeklyReset: number) => ({
  rateLimits: {
    claude: {
      updatedAt: readAgo === null ? 0 : NOW - readAgo,
      session: { usedPercent: 40.4, resetsAt: NOW + sessionReset },
      weekly: { usedPercent: 99, resetsAt: NOW + weeklyReset }
    }
  }
})

describe('parseClaudeLimits', () => {
  it('never gives a percentage from before a reset, and marks a reading that is old', () => {
    expect(parseClaudeLimits(reply(60_000, HOUR, 48 * HOUR), NOW)).toMatchObject({
      fiveHourPercent: 40,
      weeklyPercent: 99,
      old: false
    })
    expect(parseClaudeLimits(reply(6 * HOUR, -HOUR, 48 * HOUR), NOW)).toMatchObject({
      fiveHourPercent: null,
      fiveHourPassed: true,
      weeklyPercent: 99,
      old: true,
      readAt: NOW - 6 * HOUR
    })
    expect(parseClaudeLimits(reply(null, HOUR, -1), NOW)).toMatchObject({
      weeklyPercent: null,
      weeklyPassed: true,
      readAt: null,
      old: true
    })
  })
})
