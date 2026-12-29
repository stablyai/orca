import { describe, expect, it } from 'vitest'
import { parseQoderStatusJson } from './qoder-auth-status'
import {
  buildQoderRateLimits,
  isQoderUsageFrameComplete,
  parseQoderExpiryTimestamp,
  parseQoderUsageText
} from './qoder-usage-parser'

describe('qoder usage parser', () => {
  it('parses Teams usage panel with ANSI cursor escapes and org credits', () => {
    const raw = [
      '\u001b[2K\u001b[1G Qoder CLI · Usage  Status ',
      'Qoder\u001b[1CPlan:\u001b[1CTeams',
      'Plan\u001b[1CExpires\u001b[1CAt:\u001b[1CDec\u001b[1C23,\u001b[1C2026\u001b[1Cat\u001b[1C00:00:00\u001b[1CGMT+8',
      'Plan\u001b[1CCredits\u001b[1CUsed:\u001b[1C0\u001b[1C/\u001b[1C0',
      'Add-on\u001b[1CCredits\u001b[1CUsed:\u001b[1CN/A',
      'Org\u001b[1CResource\u001b[1CPackage:\u001b[1C35\u001b[1C/\u001b[1C20000'
    ].join('\r\n')

    const parsed = parseQoderUsageText(raw)
    expect(parsed).not.toBeNull()
    expect(parsed?.plan).toBe('Teams')
    expect(parsed?.planExpiresAtMs).toBe(Date.parse('Dec 23, 2026 00:00:00 +08:00'))
    expect(parsed?.planCredits).toEqual({ used: 0, total: 0 })
    expect(parsed?.addOnCredits).toBeNull()
    expect(parsed?.orgResourcePackage).toEqual({ used: 35, total: 20000 })

    const limits = buildQoderRateLimits(parsed!, 1_700_000_000_000)
    expect(limits.provider).toBe('qoder')
    expect(limits.status).toBe('ok')
    expect(limits.planType).toBe('Teams')
    expect(limits.buckets).toEqual([
      {
        id: 'qoder-shared-credits',
        name: 'Shared Credits (35 / 20,000)',
        usedPercent: 0.2,
        windowMinutes: 43_200,
        resetsAt: Date.parse('Dec 23, 2026 00:00:00 +08:00'),
        resetDescription: 'Dec 23, 2026 at 00:00:00 GMT+8'
      }
    ])
  })

  it('parses personal plan credits and add-on credits even with collapsed TUI whitespace', () => {
    const raw = [
      'QoderPlan:Pro',
      'PlanExpiresAt:Dec23,2026at00:00:00GMT+8',
      'PlanCreditsUsed:450/2000',
      'Add-onCreditsUsed:25/500',
      'OrgResourcePackage:200/1000'
    ].join('\n')

    const parsed = parseQoderUsageText(raw)
    expect(parsed).not.toBeNull()
    expect(parsed?.planExpiresAtMs).toBe(Date.parse('Dec 23, 2026 00:00:00 +08:00'))

    const limits = buildQoderRateLimits(parsed!, 1_700_000_000_000)
    expect(limits.planType).toBe('Pro')
    expect(
      limits.buckets?.map((bucket) => ({ name: bucket.name, usedPercent: bucket.usedPercent }))
    ).toEqual([
      { name: 'Plan Credits (450 / 2,000)', usedPercent: 22.5 },
      { name: 'Shared Credits (200 / 1,000)', usedPercent: 20 },
      { name: 'Add-on Credits (25 / 500)', usedPercent: 5 }
    ])
  })

  it('omits pools without usable credits and reports unavailable when none remain', () => {
    const raw = [
      'QoderPlan:Teams',
      'PlanExpiresAt:Dec23,2026at00:00:00GMT+8',
      'PlanCreditsUsed:0/0',
      'Add-onCreditsUsed:N/A',
      'OrgResourcePackage:0/0'
    ].join('\n')

    const parsed = parseQoderUsageText(raw)
    expect(parsed).not.toBeNull()

    const limits = buildQoderRateLimits(parsed!, 1_700_000_000_000)
    expect(limits.status).toBe('unavailable')
    expect(limits.buckets).toBeUndefined()
    expect(limits.error).toBe('Qoder did not report any usable credit limits.')
    expect(limits.usageMetadata?.failureKind).toBe('usage-unavailable')
  })

  it('returns null for unrecognized output and N/A timestamps', () => {
    expect(parseQoderUsageText('Loading...')).toBeNull()
    expect(parseQoderUsageText('QoderPlan:Teams')).toBeNull()
    expect(parseQoderExpiryTimestamp('N/A')).toBeNull()
  })

  it('parses full and half-hour GMT offsets without collapsing them', () => {
    expect(parseQoderExpiryTimestamp('Dec 23, 2026 at 00:00:00 GMT+08:00')).toBe(
      Date.UTC(2026, 11, 22, 16, 0, 0)
    )
    expect(parseQoderExpiryTimestamp('Dec23,2026at00:00:00GMT+08:00')).toBe(
      Date.UTC(2026, 11, 22, 16, 0, 0)
    )
    expect(parseQoderExpiryTimestamp('Dec 23, 2026 at 00:00:00 GMT+05:30')).toBe(
      Date.UTC(2026, 11, 22, 18, 30, 0)
    )
    expect(parseQoderExpiryTimestamp('Dec 23, 2026 at 00:00:00 GMT-05:00')).toBe(
      Date.UTC(2026, 11, 23, 5, 0, 0)
    )
  })

  it('waits for a complete /usage frame instead of accepting only Plan Credits', () => {
    const partial = [
      'QoderPlan:Teams',
      'PlanExpiresAt:Dec23,2026at00:00:00GMT+8',
      'PlanCreditsUsed:0/0'
    ].join('\n')
    expect(isQoderUsageFrameComplete(partial)).toBe(false)
    expect(parseQoderUsageText(partial)).toBeNull()

    const complete = [partial, 'Add-onCreditsUsed:N/A', 'OrgResourcePackage:35/20000'].join('\n')
    expect(isQoderUsageFrameComplete(complete)).toBe(true)
    expect(parseQoderUsageText(complete)?.orgResourcePackage).toEqual({ used: 35, total: 20000 })

    const withFooter = [partial, 'Total duration: 1s  Esc back'].join('\n')
    expect(isQoderUsageFrameComplete(withFooter)).toBe(true)
  })

  it('keeps stable bucket ids when credit counts change', () => {
    const build = (plan: string, shared: string, addOn: string) =>
      buildQoderRateLimits(
        parseQoderUsageText(
          [
            'QoderPlan:Pro',
            `PlanCreditsUsed:${plan}`,
            `Add-onCreditsUsed:${addOn}`,
            `OrgResourcePackage:${shared}`
          ].join('\n')
        )!,
        1_700_000_000_000
      )
    const first = build('450/2000', '200/1000', '25/500')
    const second = build('500/2000', '250/1000', '30/500')
    expect(first.buckets?.map((bucket) => bucket.id)).toEqual([
      'qoder-plan-credits',
      'qoder-shared-credits',
      'qoder-addon-credits'
    ])
    expect(second.buckets?.map((bucket) => bucket.id)).toEqual(
      first.buckets?.map((bucket) => bucket.id)
    )
    expect(second.buckets?.[0]?.name).not.toBe(first.buckets?.[0]?.name)
  })

  it('parses qodercli status -o json and hashes login provenance without exposing identity', () => {
    const status = parseQoderStatusJson(
      JSON.stringify({
        logged_in: true,
        email: 'dev@example.com',
        username: '12345',
        user_type: 'teams',
        org_id: 'org-1',
        auth_source: 'local',
        login_method: 'browser'
      })
    )
    expect(status?.loggedIn).toBe(true)
    expect(status?.authProvenance).toMatch(/^qoder:[a-f0-9]{16}$/)
    expect(JSON.stringify(status)).not.toContain('dev@example.com')
    expect(JSON.stringify(status)).not.toContain('12345')

    const reordered = parseQoderStatusJson(
      JSON.stringify({
        login_method: 'browser',
        org_id: 'org-1',
        username: '12345',
        email: 'DEV@example.com',
        logged_in: true,
        version: '2.0.0'
      })
    )
    expect(reordered?.authProvenance).toBe(status?.authProvenance)

    const otherAccount = parseQoderStatusJson(
      JSON.stringify({ logged_in: true, email: 'other@example.com', username: '12345' })
    )
    expect(otherAccount?.authProvenance).toBeTruthy()
    expect(otherAccount?.authProvenance).not.toBe(status?.authProvenance)

    expect(parseQoderStatusJson(JSON.stringify({ logged_in: false, version: '1.1.98' }))).toEqual({
      loggedIn: false
    })
    expect(parseQoderStatusJson('not json')).toBeNull()
  })
})
