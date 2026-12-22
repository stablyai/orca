import { describe, expect, it } from 'vitest'
import type {
  ProviderRateLimits,
  RateLimitState
} from '../../shared/agent-usage/rate-limits/rate-limit-types'
import { formatUsageReport } from './usage-format'
import { buildUsageReport } from './usage-report'

const NOW = Date.parse('2026-12-21T12:00:00Z')
const HOUR = 3_600_000

function limits(
  provider: ProviderRateLimits['provider'],
  overrides: Partial<ProviderRateLimits> = {}
): ProviderRateLimits {
  return {
    provider,
    session: {
      usedPercent: 22,
      windowMinutes: 300,
      resetsAt: NOW + 2 * HOUR,
      resetDescription: null
    },
    weekly: {
      usedPercent: 19,
      windowMinutes: 10_080,
      resetsAt: NOW + 125 * HOUR,
      resetDescription: null
    },
    updatedAt: NOW - 60_000,
    error: null,
    status: 'ok',
    ...overrides
  }
}

function state(overrides: Partial<RateLimitState>): RateLimitState {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the report reads only provider readings and account lists.
  return {
    claude: null,
    codex: null,
    gemini: null,
    opencodeGo: null,
    kimi: null,
    minimax: null,
    grok: null,
    antigravity: null,
    cursor: null,
    copilot: null,
    zcode: null,
    muse: null,
    deepseek: null,
    mistralVibe: null,
    inactiveClaudeAccounts: [],
    inactiveCodexAccounts: [],
    ...overrides
  } as RateLimitState
}

describe('buildUsageReport', () => {
  it('reports each window with its reset time and pace', () => {
    const report = buildUsageReport(state({ codex: limits('codex') }), NOW)
    expect(report).toEqual({
      generatedAt: '2026-12-21T12:00:00.000Z',
      providers: [
        {
          provider: 'codex',
          name: 'Codex',
          accountId: null,
          active: true,
          status: 'ok',
          stale: false,
          updatedAt: '2026-12-21T11:59:00.000Z',
          error: null,
          windows: [
            {
              kind: 'session',
              windowMinutes: 300,
              usedPercent: 22,
              remainingPercent: 78,
              resetsAt: '2026-12-21T14:00:00.000Z',
              expectedRemainingPercent: 40,
              pace: 'under_pace',
              resetPassed: false
            },
            {
              kind: 'weekly',
              windowMinutes: 10_080,
              usedPercent: 19,
              remainingPercent: 81,
              resetsAt: '2026-12-26T17:00:00.000Z',
              expectedRemainingPercent: 74.4,
              pace: 'under_pace',
              resetPassed: false
            }
          ]
        }
      ]
    })
  })

  it('lists Claude, Codex and Antigravity first, then inactive accounts after each active one', () => {
    const report = buildUsageReport(
      state({
        cursor: limits('cursor'),
        antigravity: limits('antigravity'),
        claude: limits('claude', {
          usageMetadata: { readingAccount: { accountId: 'a1', runtime: 'host', wslDistro: null } }
        }),
        inactiveClaudeAccounts: [
          { accountId: 'a2', rateLimits: limits('claude'), updatedAt: NOW, isFetching: false },
          { accountId: 'a3', rateLimits: null, updatedAt: NOW, isFetching: true }
        ]
      }),
      NOW
    )
    expect(
      report.providers.map((entry) => [entry.provider, entry.accountId, entry.active])
    ).toEqual([
      ['claude', 'a1', true],
      ['claude', 'a2', false],
      ['antigravity', null, true],
      ['cursor', null, true]
    ])
  })

  it('marks a last reading whose refresh failed as stale', () => {
    const report = buildUsageReport(
      state({ claude: limits('claude', { status: 'error', error: 'Network error' }) }),
      NOW
    )
    expect(report.providers[0]).toMatchObject({ stale: true, error: 'Network error' })
  })

  it('reports a provider without a reading as having no windows, not as stale', () => {
    const report = buildUsageReport(
      state({
        claude: limits('claude', {
          session: null,
          weekly: null,
          status: 'error',
          error: 'Sign in again'
        })
      }),
      NOW
    )
    expect(report.providers[0]).toMatchObject({ windows: [], stale: false })
  })

  it('leaves out providers that were never set up', () => {
    const report = buildUsageReport(
      state({
        codex: limits('codex'),
        kimi: limits('kimi', {
          session: null,
          weekly: null,
          status: 'unavailable',
          error: 'Not signed in to Kimi Code'
        })
      }),
      NOW
    )
    expect(report.providers.map((entry) => entry.provider)).toEqual(['codex'])
  })

  it('drops pace from a window whose reset has passed', () => {
    const report = buildUsageReport(
      state({
        claude: limits('claude', {
          session: {
            usedPercent: 97,
            windowMinutes: 300,
            resetsAt: NOW - HOUR,
            resetDescription: null
          }
        })
      }),
      NOW
    )
    expect(report.providers[0]?.windows[0]).toMatchObject({
      remainingPercent: 3,
      pace: null,
      resetPassed: true
    })
  })
})

describe('formatUsageReport', () => {
  it('prints one line per window with what is left, the reset and the pace', () => {
    const report = buildUsageReport(
      state({
        codex: limits('codex'),
        claude: limits('claude', { session: null, weekly: null, error: 'Sign in again' })
      }),
      NOW
    )
    expect(formatUsageReport(report)).toBe(
      [
        'Claude (active)',
        '  No usage reading: Sign in again',
        '',
        'Codex (active)',
        '  5h   78% left  resets in 2h  under pace',
        '  7d   81% left  resets in 5d 5h  under pace'
      ].join('\n')
    )
  })

  it('says when the host has no readings', () => {
    expect(formatUsageReport(buildUsageReport(state({}), NOW))).toBe(
      'No usage readings on this Orca host.'
    )
  })
})
