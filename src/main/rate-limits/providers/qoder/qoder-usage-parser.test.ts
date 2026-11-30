import { describe, expect, it } from 'vitest'
import {
  buildQoderRateLimits,
  parseQoderExpiryTimestamp,
  parseQoderUsageText
} from './qoder-usage-parser'
import { parseQoderStatusJson } from './qoder-auth-status'
import { extractQoderLoginUrl } from '../../../qoder-accounts/qoder-login-session'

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
        name: 'Plan Credits (0 / 0)',
        usedPercent: 0,
        quotaUnavailable: true,
        windowMinutes: 43_200,
        resetsAt: Date.parse('Dec 23, 2026 00:00:00 +08:00'),
        resetDescription: 'Dec 23, 2026 at 00:00:00 GMT+8'
      },
      {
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

  it('returns null for unrecognized output and N/A timestamps', () => {
    expect(parseQoderUsageText('Loading...')).toBeNull()
    expect(parseQoderUsageText('QoderPlan:Teams')).toBeNull()
    expect(parseQoderExpiryTimestamp('N/A')).toBeNull()
  })

  it('parses qodercli status -o json for logged-in and signed-out states', () => {
    expect(
      parseQoderStatusJson(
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
    ).toEqual({
      loggedIn: true,
      email: 'dev@example.com',
      username: '12345',
      userType: 'teams',
      orgId: 'org-1',
      authSource: 'local',
      loginMethod: 'browser'
    })

    expect(parseQoderStatusJson(JSON.stringify({ logged_in: false, version: '1.1.98' }))).toEqual({
      loggedIn: false,
      email: null,
      username: null,
      userType: null,
      orgId: null,
      authSource: null,
      loginMethod: null
    })
  })

  it('extracts browser authorization URL from qodercli login stdout', () => {
    const stdout = [
      'Starting browser login...',
      'Please open the following URL in your browser to sign in:',
      '  https://qoder.com/device/selectAccounts?sourceType=CLI&nonce=abc123.',
      'Waiting for browser authorization...'
    ].join('\n')
    expect(extractQoderLoginUrl(stdout)).toBe(
      'https://qoder.com/device/selectAccounts?sourceType=CLI&nonce=abc123'
    )
  })
})
