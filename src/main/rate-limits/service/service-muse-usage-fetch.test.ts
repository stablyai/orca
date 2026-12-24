import { describe, expect, it, vi } from 'vitest'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { parseMuseLoginIdentity } from '../providers/muse/muse-login-identity'
import { MuseWeeklyExpiry, withEarlierMuseWeekly } from './service-muse-usage-fetch'

const NOW = 1_798_095_392_179
const HOUR = 3_600_000

const loginOf = (label: string): string | undefined =>
  parseMuseLoginIdentity(
    `{"jsonrpc":"2.0","id":1,"result":{"serverInfo":{"name":"muse"}}}\n${JSON.stringify({
      jsonrpc: '2.0',
      id: 2,
      result: { state: 'accountLogin', label, credentialRequired: true }
    })}\n`
  )

function reading(login: string | undefined, over: Partial<ProviderRateLimits>): ProviderRateLimits {
  return {
    provider: 'muse',
    session: null,
    weekly: null,
    updatedAt: NOW,
    error: null,
    status: 'ok',
    usageMetadata: { authProvenance: login },
    ...over
  }
}

const earlier = (login: string | undefined, weeklyResetsAt: number | null = NOW + HOUR) =>
  reading(login, {
    updatedAt: NOW - 6 * HOUR,
    // A 5-hour window that has not reset must still not come back.
    session: { usedPercent: 32, windowMinutes: 300, resetsAt: NOW + HOUR, resetDescription: null },
    weekly: {
      usedPercent: 49,
      windowMinutes: 10_080,
      resetsAt: weeklyResetsAt,
      resetDescription: null
    }
  })
const empty = (login: string | undefined) => reading(login, { status: 'error', error: 'none yet' })

describe('withEarlierMuseWeekly', () => {
  it('keeps only the weekly figure, dated and never as a current reading', () => {
    const kept = withEarlierMuseWeekly(empty(loginOf('a')), earlier(loginOf('a')), NOW)
    expect(kept.weekly?.usedPercent).toBe(49)
    expect(kept.session).toBeNull()
    expect(kept.status).toBe('error')
    expect(kept.updatedAt).toBe(NOW - 6 * HOUR)
  })

  it.each([
    ['another login', loginOf('b'), earlier(loginOf('a'))],
    ['an unnamed current login', undefined, earlier(loginOf('a'))],
    ['two unnamed logins', undefined, earlier(undefined)],
    ['a weekly window that has reset', loginOf('a'), earlier(loginOf('a'), NOW)],
    ['a weekly window with no reset time', loginOf('a'), earlier(loginOf('a'), null)]
  ])('drops the figure for %s', (_name, login, previous) => {
    expect(withEarlierMuseWeekly(empty(login), previous, NOW).weekly).toBeNull()
  })
})

it('expires the same kept figure after a stop and restart', () => {
  vi.useFakeTimers({ now: NOW })
  try {
    const kept = {
      ...withEarlierMuseWeekly(empty(loginOf('a')), earlier(loginOf('a')), NOW),
      usageMetadata: { failureKind: 'usage-not-reported' as const }
    }
    const expiry = new MuseWeeklyExpiry()
    const onExpired = vi.fn()
    expiry.watch(kept, onExpired)
    expiry.stop()
    vi.advanceTimersByTime(HOUR / 2)
    expiry.watch(kept, onExpired)
    vi.advanceTimersByTime(HOUR / 2)
    expect(onExpired).toHaveBeenCalledTimes(1)
  } finally {
    vi.useRealTimers()
  }
})
