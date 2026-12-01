import { expect, it, vi } from 'vitest'
import { mergeGrokBuildUsage } from '../../../shared/agent-usage/display/grok-cursor-usage-dedupe'
import { getUsageWindowSections } from '../../../shared/agent-usage/display/usage-provider-windows'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { getMainHttpClient } from '../../network/http-client'
import { fetchGrokRateLimits } from './grok/grok-fetcher'
import {
  bindUsageEmail,
  cursorWithSharedGrokPlan,
  successfulUsageMetadata
} from './grok-cursor-shared-plan'

const now = 1_800_000_000_000
const grokAuth = {
  status: 'ok',
  session: {
    accessToken: 'fixture',
    expiresAtMs: null,
    email: null,
    userId: null,
    teamId: null,
    oidcClientId: null
  }
} as const
const week = {
  windowMinutes: 10_080,
  resetsAt: now + 60_000,
  resetDescription: null,
  usedPercent: 64
}
const grok: ProviderRateLimits = {
  provider: 'grok',
  status: 'ok',
  weekly: week,
  session: null,
  updatedAt: now,
  error: null,
  usageMetadata: successfulUsageMetadata(
    bindUsageEmail({ isUnifiedBillingUser: true }, 'SAMPLE@example.invalid')
  )
}
const cursor: ProviderRateLimits = {
  ...grok,
  provider: 'cursor',
  weekly: null,
  monthly: { ...week, usedPercent: 78 },
  planType: 'super',
  buckets: [
    { ...week, name: 'Cursor Models', usedPercent: 64.56 },
    { ...week, name: 'Other Models', usedPercent: 13 },
    { ...week, name: 'On-demand', usedPercent: 5 }
  ],
  usageMetadata: successfulUsageMetadata(
    bindUsageEmail({ source: 'cli' }, 'sample@example.invalid')
  )
}

function roster(g: ProviderRateLimits | null, c: ProviderRateLimits | null) {
  return mergeGrokBuildUsage(
    [g, cursorWithSharedGrokPlan(g, c)].filter((p) => p !== null),
    now
  )
}

it('combines a confirmed shared weekly quota and preserves independent Cursor allowances', () => {
  const rows = roster(grok, cursor)
  expect(rows).toHaveLength(1)
  expect(
    getUsageWindowSections(rows[0]).map((s) => [
      s.kind === 'bucket' ? s.name : s.kind,
      s.window?.usedPercent
    ])
  ).toEqual([
    ['weekly', 64],
    ['plan', 78],
    ['Other Models', 13],
    ['On-demand', 5]
  ])
})

it.each([false, undefined])(
  'keeps both rows when Grok unified billing is %s',
  (isUnifiedBillingUser) => {
    const g = {
      ...grok,
      usageMetadata: bindUsageEmail({ isUnifiedBillingUser }, 'sample@example.invalid')
    }
    expect(roster(g, cursor)).toEqual([g, cursor])
  }
)

it('rejects conflicting unified billing flags in the Grok response', async ({ onTestFinished }) => {
  const fetch = vi.spyOn(getMainHttpClient(), 'fetch').mockResolvedValue(
    Response.json({
      isUnifiedBillingUser: false,
      config: { isUnifiedBillingUser: true, creditUsagePercent: 64 }
    })
  )
  onTestFinished(() => fetch.mockRestore())
  const reading = await fetchGrokRateLimits({ authReadResult: grokAuth })
  expect(reading).toMatchObject({ status: 'ok', usageMetadata: { isUnifiedBillingUser: false } })
})

it('uses fallback billing evidence when the fallback establishes a zero weekly reading', async ({
  onTestFinished
}) => {
  const fetch = vi
    .spyOn(getMainHttpClient(), 'fetch')
    .mockRejectedValue(new Error('Unexpected billing request'))
  onTestFinished(() => fetch.mockRestore())
  const start = '2026-01-01T00:00:00Z'
  const end = '2026-01-08T00:00:00Z'
  const credits = {
    isUnifiedBillingUser: true,
    config: {
      currentPeriod: { type: 'USAGE_PERIOD_TYPE_WEEKLY', start, end },
      billingPeriodStart: start,
      billingPeriodEnd: end,
      prepaidBalance: { val: '0' }
    }
  }
  const onDemandCap = { val: '0' }
  for (const [fallback, expectedUnified] of [
    [{ isUnifiedBillingUser: false, config: { isUnifiedBillingUser: true, onDemandCap } }, false],
    [{ config: { onDemandCap } }, true]
  ] as const) {
    fetch
      .mockResolvedValueOnce(Response.json(credits))
      .mockResolvedValueOnce(Response.json(fallback))
    const reading = await fetchGrokRateLimits({ authReadResult: grokAuth })
    expect(reading).toMatchObject({
      status: 'ok',
      weekly: { usedPercent: 0 },
      usageMetadata: { isUnifiedBillingUser: expectedUnified }
    })
  }
})

it('splits at the earlier Cursor Models reset even within the reset tolerance', () => {
  const resetsAt = week.resetsAt - 30_000
  const earlier = {
    ...cursor,
    monthly: { ...week, resetsAt, usedPercent: 78 },
    buckets: [{ ...week, resetsAt, name: 'Cursor Models', usedPercent: 64.56 }]
  }
  const pair = [grok, cursorWithSharedGrokPlan(grok, earlier) ?? earlier]
  expect(mergeGrokBuildUsage(pair, resetsAt - 1)).toHaveLength(1)
  expect(mergeGrokBuildUsage(pair, resetsAt)).toEqual(pair)
})

it('keeps separately billed plans and different accounts independent', () => {
  const paid = { ...cursor, planType: 'pro' }
  const other = { ...cursor, usageMetadata: bindUsageEmail({}, 'other@example.invalid') }
  expect(roster(grok, paid)).toEqual([grok, paid])
  expect(roster(grok, other)).toEqual([grok, other])
})

it('keeps an eligible monthly Cursor workspace separate under the same login', () => {
  const month = { ...week, windowMinutes: 30 * 24 * 60 }
  const workspace = {
    ...cursor,
    monthly: { ...month, usedPercent: 78 },
    buckets: [{ ...month, name: 'Cursor Models', usedPercent: 64.56 }]
  }
  expect(cursorWithSharedGrokPlan(grok, workspace)).toBe(workspace)
  expect(roster(grok, workspace)).toEqual([grok, workspace])
})

it('keeps the signed-in side alone and older hosts separate', () => {
  expect(roster(null, cursor)).toEqual([cursor])
  expect(roster(grok, null)).toEqual([grok])
  expect(mergeGrokBuildUsage([grok, cursor], now)).toEqual([grok, cursor])
})

it('preserves a failed Cursor reading with retained windows and rejects a stale Grok week', () => {
  const confirmed = cursorWithSharedGrokPlan(grok, cursor)
  if (!confirmed) {
    throw new Error('Expected a Cursor reading')
  }
  const expired = { ...confirmed, status: 'error' as const, error: 'Cursor sign-in expired' }
  expect(mergeGrokBuildUsage([grok, expired], now)).toEqual([grok, expired])
  expect(mergeGrokBuildUsage([grok, confirmed], now + 60_000)).toEqual([grok, confirmed])
})
