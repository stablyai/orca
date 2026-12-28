import { describe, expect, it } from 'vitest'
import type {
  ProviderRateLimits,
  RateLimitWindow
} from '#shared/agent-usage/rate-limits/rate-limit-types'
import { getUsageWindowSections } from '#shared/agent-usage/display/usage-provider-windows'
import { getStatusBarUsageSections } from '../composition/status-bar-usage-sections'
import { isUsageUrgent } from './StatusBarProviderSegment'
import {
  getTightestUsageSection,
  getTopScopedSection,
  getUrgentScopedSection,
  getUsageHeadlineSection,
  sortUsageRosterProviders
} from './usage-headline-sections'

const NOW = Date.UTC(2026, 11, 28, 12, 0, 0)

function win(usedPercent: number, windowMinutes: number): RateLimitWindow {
  return { usedPercent, windowMinutes, resetsAt: null, resetDescription: null }
}

function zcodeLimits(
  sessionUsed: number | null,
  weeklyUsed: number | null,
  mcpUsed: number | null
): ProviderRateLimits {
  return {
    provider: 'zcode',
    session: sessionUsed === null ? null : win(sessionUsed, 300),
    weekly: weeklyUsed === null ? null : win(weeklyUsed, 10_080),
    monthly: mcpUsed === null ? null : win(mcpUsed, 30 * 24 * 60),
    updatedAt: NOW,
    error: null,
    status: 'ok'
  }
}

describe('ZCode compact usage headline', () => {
  it.each([
    { sessionUsed: 12, weeklyUsed: 38, mcpUsed: 95, expected: 38, expectedLabel: 'wk' },
    { sessionUsed: 64, weeklyUsed: 20, mcpUsed: 100, expected: 64, expectedLabel: '5h' },
    { sessionUsed: 0, weeklyUsed: null, mcpUsed: 100, expected: 0, expectedLabel: '5h' },
    { sessionUsed: null, weeklyUsed: 27, mcpUsed: 88, expected: 27, expectedLabel: 'wk' }
  ])(
    'prefers the tightest model window ($expected%) over monthly MCP ($mcpUsed%)',
    ({ sessionUsed, weeklyUsed, mcpUsed, expected, expectedLabel }) => {
      const limits = zcodeLimits(sessionUsed, weeklyUsed, mcpUsed)

      expect(getUsageHeadlineSection(limits, undefined, 'all')).toMatchObject({
        label: expectedLabel,
        window: { usedPercent: expected }
      })
      expect(getUsageHeadlineSection(limits)).toMatchObject({
        label: expectedLabel,
        window: { usedPercent: expected }
      })
      expect(getStatusBarUsageSections(limits, 'compact')).toMatchObject([
        {
          key: 'headline',
          label: expectedLabel,
          windowLabel: expectedLabel,
          window: { usedPercent: expected }
        }
      ])
      expect(getUrgentScopedSection(limits)?.window.usedPercent ?? null).toBe(
        mcpUsed >= 90 ? mcpUsed : null
      )
    }
  )

  it('falls back cleanly to monthly MCP when no model window exists', () => {
    const mcpOnly = zcodeLimits(null, null, 72)

    expect(getUsageHeadlineSection(mcpOnly, undefined, 'all')).toMatchObject({
      label: 'MCP',
      window: { usedPercent: 72 }
    })
    expect(getUsageHeadlineSection(mcpOnly)).toBeNull()
    expect(getTopScopedSection(mcpOnly)).toMatchObject({
      label: 'MCP',
      window: { usedPercent: 72 }
    })
    expect(getStatusBarUsageSections(mcpOnly, 'compact')).toMatchObject([
      {
        key: 'headline',
        label: 'MCP',
        windowLabel: undefined,
        window: { usedPercent: 72 }
      }
    ])
  })

  it('retains MCP in window lists and urgency checks while keeping primary sort order', () => {
    const zcode = zcodeLimits(12, 38, 100)
    const codex: ProviderRateLimits = {
      provider: 'codex',
      session: win(50, 300),
      weekly: null,
      updatedAt: NOW,
      error: null,
      status: 'ok'
    }

    expect(getUsageWindowSections(zcode).map((section) => section.kind)).toEqual([
      'session',
      'weekly',
      'mcp'
    ])
    expect(getStatusBarUsageSections(zcode, 'verbose').map((section) => section.key)).toEqual([
      'session',
      'weekly'
    ])
    expect(getTightestUsageSection(zcode, undefined, 'all')).toMatchObject({
      label: 'MCP',
      window: { usedPercent: 100 }
    })
    expect(isUsageUrgent(zcode)).toBe(true)
    expect(sortUsageRosterProviders([zcode, codex]).map((p) => p.provider)).toEqual([
      'codex',
      'zcode'
    ])
  })
})
