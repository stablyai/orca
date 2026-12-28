// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import type {
  ProviderRateLimits,
  RateLimitWindow
} from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { getUsageWindowSections } from '../../../../../shared/agent-usage/display/usage-provider-windows'
import { getStatusBarUsageSections } from '../composition/status-bar-usage-sections'
import { ProviderSegment, isUsageUrgent } from './StatusBarProviderSegment'
import { UsageOverflowChip } from './usage-overflow-chip'
import { UsageRow } from './UsageRosterPanel'
import { UsageRosterRowSummary } from './UsageRosterRowSummary'
import {
  getTightestUsageSection,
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

afterEach(cleanup)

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

      expect(getUsageHeadlineSection(limits, undefined, 'all')?.window.usedPercent).toBe(expected)
      expect(getUsageHeadlineSection(limits, undefined, 'all')?.label).toBe(expectedLabel)
      expect(getUsageHeadlineSection(limits)?.window.usedPercent).toBe(expected)
      expect(getStatusBarUsageSections(limits, 'compact')).toMatchObject([
        {
          key: 'headline',
          label: expectedLabel,
          windowLabel: expectedLabel,
          window: { usedPercent: expected }
        }
      ])

      for (const display of ['used', 'remaining'] as const) {
        const shown = display === 'used' ? expected : 100 - expected
        const suffix = display === 'used' ? 'used' : 'left'
        const segment = render(<ProviderSegment p={limits} mode="compact" display={display} />)
        expect(segment.container.textContent).toBe(`${shown}% ${expectedLabel}`)
        expect(segment.container.firstElementChild?.getAttribute('title')).toBe(
          `ZCode ${expectedLabel} ${shown}% ${suffix}`
        )
        segment.unmount()

        const summary = render(<UsageRosterRowSummary p={limits} display={display} now={NOW} />)
        expect(summary.container.textContent).toContain(`${shown}%`)
        if (mcpUsed >= 90) {
          const mcpShown = display === 'used' ? mcpUsed : 100 - mcpUsed
          expect(summary.container.querySelector('[data-usage-scoped-urgent]')?.textContent).toBe(
            `MCP ${mcpShown}%`
          )
        }
        summary.unmount()
      }
    }
  )

  it('falls back cleanly to monthly MCP when no model window exists', () => {
    const mcpOnly = zcodeLimits(null, null, 72)

    expect(getUsageHeadlineSection(mcpOnly, undefined, 'all')).toMatchObject({
      label: 'MCP',
      window: { usedPercent: 72 }
    })
    expect(getUsageHeadlineSection(mcpOnly)).toBeNull()
    expect(getStatusBarUsageSections(mcpOnly, 'compact')).toMatchObject([
      { key: 'headline', label: 'MCP', window: { usedPercent: 72 } }
    ])

    const segment = render(<ProviderSegment p={mcpOnly} mode="compact" display="used" />)
    expect(segment.container.textContent).toBe('72% MCP')
    expect(segment.container.firstElementChild?.getAttribute('title')).toBe('ZCode MCP 72% used')
    segment.unmount()

    const summary = render(<UsageRosterRowSummary p={mcpOnly} display="used" now={NOW} />)
    expect(summary.container.querySelector('[data-usage-scoped-only]')?.textContent).toBe('MCP 72%')
  })

  it('retains MCP in detailed view, popover rows, and urgency checks while keeping primary sort order', () => {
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
    expect(getTightestUsageSection(zcode, undefined, 'all')?.label).toBe('MCP')
    expect(isUsageUrgent(zcode)).toBe(true)
    expect(sortUsageRosterProviders([zcode, codex]).map((p) => p.provider)).toEqual([
      'codex',
      'zcode'
    ])

    const overflow = render(<UsageOverflowChip hidden={[zcode]} providerCount={2} display="used" />)
    expect(overflow.container.firstElementChild?.getAttribute('title')).toBe(
      'Also: ZCode wk 38% used'
    )
    overflow.unmount()

    const row = render(
      <UsageRow
        p={zcode}
        display="used"
        mode="verbose"
        state={{ kind: 'usage', statusLabel: null }}
        showSignInAction={false}
        now={NOW}
      />
    )
    expect(row.container.querySelector('[data-usage-window="5h"]')?.textContent).toContain('12%')
    expect(row.container.querySelector('[data-usage-window="Weekly"]')?.textContent).toContain(
      '38%'
    )
    expect(row.container.querySelector('[data-usage-window="MCP"]')?.textContent).toContain('100%')
  })
})
