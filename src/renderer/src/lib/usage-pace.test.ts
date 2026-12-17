import { describe, expect, it } from 'vitest'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import {
  SURPLUS_DELTA_STOPS,
  clampPercent,
  computeUsagePaceColor,
  evaluateUsagePace,
  formatUsagePaceDelta,
  getClaudeCompactStatusSections,
  getUsagePaceBarFillStyle,
  getUsagePaceBarMarkerPercent,
  getUsagePaceTextStyle
} from './usage-pace'

const HOUR_MS = 3_600_000
const DAY_MS = 86_400_000
const NOW = Date.UTC(2026, 11, 16, 12, 0, 0)

describe('clampPercent', () => {
  it('clamps finite values into 0..100 and guards non-finite inputs', () => {
    expect(clampPercent(-12)).toBe(0)
    expect(clampPercent(42.5)).toBe(42.5)
    expect(clampPercent(135)).toBe(100)
    expect(clampPercent(Number.NaN)).toBe(0)
    expect(clampPercent(Number.POSITIVE_INFINITY)).toBe(0)
  })
})

describe('evaluateUsagePace', () => {
  it('computes remainingPercent, remainingTimePercent, elapsedPercent, and positive surplusDelta', () => {
    // 7d window (10080 min): 44% used -> 56% remaining; 3d left out of 7d -> 42.9% time left -> +13.1% surplus
    const pace = evaluateUsagePace(
      {
        usedPercent: 44,
        windowMinutes: 10_080,
        resetsAt: NOW + 3 * DAY_MS
      },
      NOW
    )
    expect(pace.usedPercent).toBe(44)
    expect(pace.remainingPercent).toBe(56)
    expect(pace.remainingTimePercent).toBeCloseTo(42.9, 1)
    expect(pace.elapsedPercent).toBeCloseTo(57.1, 1)
    expect(pace.surplusDelta).toBeCloseTo(13.1, 1)
    expect(pace.hasSchedule).toBe(true)
    expect(pace.isExpired).toBe(false)
    expect(pace.color.band).toBe('surplus')
  })

  it('computes negative surplusDelta when usage runs ahead of time', () => {
    // 5h window: 70% used -> 30% remaining; 4h left -> 80% time left -> -50% deficit
    const pace = evaluateUsagePace(
      {
        usedPercent: 70,
        windowMinutes: 300,
        resetsAt: NOW + 4 * HOUR_MS
      },
      NOW
    )
    expect(pace.remainingPercent).toBe(30)
    expect(pace.remainingTimePercent).toBe(80)
    expect(pace.surplusDelta).toBe(-50)
    expect(pace.color.band).toBe('critical')
    expect(pace.color.hue).toBe(0)
  })

  it('handles 0% used (100% remaining) and 100% used (0% remaining / exhausted)', () => {
    const unused = evaluateUsagePace(
      { usedPercent: 0, windowMinutes: 300, resetsAt: NOW + 2 * HOUR_MS },
      NOW
    )
    expect(unused.remainingPercent).toBe(100)
    expect(unused.remainingTimePercent).toBe(40)
    expect(unused.surplusDelta).toBe(60)
    expect(unused.color.band).toBe('strong-surplus')
    expect(unused.color.hue).toBe(168)

    const exhausted = evaluateUsagePace(
      { usedPercent: 100, windowMinutes: 300, resetsAt: NOW + 2 * HOUR_MS },
      NOW
    )
    expect(exhausted.remainingPercent).toBe(0)
    expect(exhausted.color.band).toBe('exhausted')
    expect(exhausted.color.hue).toBe(274)
    expect(exhausted.color.barColor).toBe('hsl(274 76% 54%)')
  })

  it('handles expired reset timestamps gracefully', () => {
    const pace = evaluateUsagePace(
      { usedPercent: 80, windowMinutes: 300, resetsAt: NOW - 5_000 },
      NOW
    )
    expect(pace.isExpired).toBe(true)
    expect(pace.hasSchedule).toBe(true)
    expect(pace.remainingTimePercent).toBe(0)
    expect(pace.elapsedPercent).toBe(100)
    expect(pace.surplusDelta).toBe(20)
    expect(pace.color.band).toBe('strong-surplus')
  })

  it('degrades smoothly when resetsAt is null or windowMinutes is 0', () => {
    const noReset = evaluateUsagePace({ usedPercent: 20, windowMinutes: 300, resetsAt: null }, NOW)
    expect(noReset.hasSchedule).toBe(false)
    expect(noReset.remainingTimePercent).toBeNull()
    expect(noReset.surplusDelta).toBeNull()
    expect(noReset.color.band).toBe('surplus')

    const noWindow = evaluateUsagePace(
      { usedPercent: 90, windowMinutes: 0, resetsAt: NOW + HOUR_MS },
      NOW
    )
    expect(noWindow.hasSchedule).toBe(false)
    expect(noWindow.surplusDelta).toBeNull()
    expect(noWindow.color.band).toBe('critical')
  })
})

describe('computeUsagePaceColor continuous spectrum', () => {
  it('interpolates hue monotonically across all deficit, on-pace, and surplus zones', () => {
    const deltas = [
      -45, -30, -24, -18, -14, -10, -7, -6.3, -5, -2, 0, 3, 5, 10, 15, 20.4, 24, 25, 35, 45, 60
    ]
    const hues = deltas.map((delta) => computeUsagePaceColor(50, delta).hue)

    for (let i = 1; i < hues.length; i++) {
      expect(hues[i]!).toBeGreaterThanOrEqual(hues[i - 1]!)
    }

    // Check exact anchor hues at key stops
    expect(computeUsagePaceColor(50, -30).hue).toBe(SURPLUS_DELTA_STOPS[0]!.h)
    expect(computeUsagePaceColor(50, -5).hue).toBe(30)
    expect(computeUsagePaceColor(50, 0).hue).toBe(58)
    expect(computeUsagePaceColor(50, 25).hue).toBe(146)
    expect(computeUsagePaceColor(50, 45).hue).toBe(168)

    // Verify bands across zones
    expect(computeUsagePaceColor(50, -20).band).toBe('critical')
    expect(computeUsagePaceColor(50, -6.3).band).toBe('warning')
    expect(computeUsagePaceColor(50, -3).band).toBe('elevated')
    expect(computeUsagePaceColor(50, 0).band).toBe('on-pace')
    expect(computeUsagePaceColor(50, 10).band).toBe('surplus')
    expect(computeUsagePaceColor(50, 24).band).toBe('strong-surplus')
  })

  it('matches live Mission Control pace scenarios (Codex 7d, Claude 7d/F7d, Claude 5h, 20% left, reset countdown)', () => {
    // Codex 7d: 51% used -> 49% remaining, 48h left (28.6%) -> +20.4% surplus -> clear green, bar right of marker
    const codex7d = evaluateUsagePace(
      { usedPercent: 51, windowMinutes: 10_080, resetsAt: NOW + 48 * HOUR_MS },
      NOW
    )
    expect(codex7d.remainingPercent).toBe(49)
    expect(codex7d.remainingTimePercent).toBeCloseTo(28.6, 1)
    expect(codex7d.surplusDelta).toBeCloseTo(20.4, 1)
    expect(codex7d.remainingPercent).toBeGreaterThan(codex7d.remainingTimePercent!)
    expect(codex7d.color.band).toBe('strong-surplus')
    expect(codex7d.color.hue).toBeGreaterThanOrEqual(138)
    expect(codex7d.color.hue).toBeLessThanOrEqual(150)

    // Claude 7d / F7d: 48% used -> 52% remaining, 4d 2h (98h) left (58.3%) -> -6.3% deficit -> vivid orange, bar left of marker
    const claude7d = evaluateUsagePace(
      { usedPercent: 48, windowMinutes: 10_080, resetsAt: NOW + 98 * HOUR_MS },
      NOW
    )
    expect(claude7d.remainingPercent).toBe(52)
    expect(claude7d.remainingTimePercent).toBeCloseTo(58.3, 1)
    expect(claude7d.surplusDelta).toBeCloseTo(-6.3, 1)
    expect(claude7d.remainingPercent).toBeLessThan(claude7d.remainingTimePercent!)
    expect(claude7d.color.band).toBe('warning')
    expect(claude7d.color.hue).toBeGreaterThanOrEqual(24)
    expect(claude7d.color.hue).toBeLessThanOrEqual(32)

    // Claude 5h: 32% used -> 68% remaining, 2h 12m (132m) left (44%) -> +24% surplus -> clear green, bar right of marker
    const claude5h = evaluateUsagePace(
      { usedPercent: 32, windowMinutes: 300, resetsAt: NOW + 132 * 60_000 },
      NOW
    )
    expect(claude5h.remainingPercent).toBe(68)
    expect(claude5h.remainingTimePercent).toBe(44)
    expect(claude5h.surplusDelta).toBe(24)
    expect(claude5h.remainingPercent).toBeGreaterThan(claude5h.remainingTimePercent!)
    expect(claude5h.color.band).toBe('strong-surplus')
    expect(claude5h.color.hue).toBeGreaterThanOrEqual(140)
    expect(claude5h.color.hue).toBeLessThanOrEqual(150)

    // Last 20% remaining -> 20% left-aligned bar width
    const lowTank = evaluateUsagePace(
      { usedPercent: 80, windowMinutes: 300, resetsAt: NOW + 60 * 60_000 },
      NOW
    )
    expect(lowTank.remainingPercent).toBe(20)
    expect(getUsagePaceBarFillStyle(lowTank.color, lowTank.remainingPercent).width).toBe('20%')

    // Reset approaching -> marker moves strictly right-to-left down to 0% at reset
    const markers = [300, 180, 132, 30, 0].map((minsLeft) =>
      getUsagePaceBarMarkerPercent(
        evaluateUsagePace(
          { usedPercent: 30, windowMinutes: 300, resetsAt: NOW + minsLeft * 60_000 },
          NOW
        ),
        'remaining'
      )
    )
    expect(markers).toEqual([100, 60, 44, 10, 0])
  })

  it('produces valid CSS custom properties and bar fill styles', () => {
    const color = computeUsagePaceColor(60, 12)
    const textStyle = getUsagePaceTextStyle(color)
    expect(textStyle['--usage-pace-light']).toMatch(/^hsl\(/)
    expect(textStyle['--usage-pace-dark']).toMatch(/^hsl\(/)

    const barStyle = getUsagePaceBarFillStyle(color, 60)
    expect(barStyle.width).toBe('60%')
    expect(barStyle.backgroundColor).toBe(color.barColor)
    expect(barStyle.backgroundImage).toContain(color.barColorEnd)
  })
})

describe('getUsagePaceBarMarkerPercent & formatUsagePaceDelta', () => {
  it('places marker at remainingTimePercent in remaining mode and elapsedPercent in used mode', () => {
    const pace = evaluateUsagePace(
      { usedPercent: 40, windowMinutes: 300, resetsAt: NOW + 1.5 * HOUR_MS },
      NOW
    )
    expect(getUsagePaceBarMarkerPercent(pace, 'remaining')).toBe(30)
    expect(getUsagePaceBarMarkerPercent(pace, 'used')).toBe(70)

    const unscheduled = evaluateUsagePace(
      { usedPercent: 40, windowMinutes: 300, resetsAt: null },
      NOW
    )
    expect(getUsagePaceBarMarkerPercent(unscheduled, 'remaining')).toBeNull()
    expect(getUsagePaceBarMarkerPercent(unscheduled, 'used')).toBeNull()
  })

  it('formats surplus deltas compactly with explicit sign', () => {
    expect(formatUsagePaceDelta(12.4)).toBe('+12%')
    expect(formatUsagePaceDelta(-3.2)).toBe('-3%')
    expect(formatUsagePaceDelta(0.2)).toBe('±0%')
    expect(formatUsagePaceDelta(-0.4)).toBe('±0%')
    expect(formatUsagePaceDelta(null)).toBeNull()
  })
})

describe('getClaudeCompactStatusSections', () => {
  const baseClaude: ProviderRateLimits = {
    provider: 'claude',
    status: 'ok',
    session: {
      usedPercent: 0,
      windowMinutes: 300,
      resetsAt: NOW + 4 * HOUR_MS,
      resetDescription: null
    },
    weekly: {
      usedPercent: 17,
      windowMinutes: 10_080,
      resetsAt: NOW + 4 * DAY_MS,
      resetDescription: null
    },
    fableWeekly: {
      usedPercent: 9,
      windowMinutes: 10_080,
      resetsAt: NOW + 4 * DAY_MS,
      resetDescription: null
    },
    updatedAt: NOW,
    error: null
  }

  it('groups weekly, 5h session, and Fable together for Claude in compact order', () => {
    const sections = getClaudeCompactStatusSections(baseClaude)
    expect(sections?.map((s) => [s.key, s.label, s.alwaysShowLabel])).toEqual([
      ['weekly', '', false],
      ['session', '5h', true],
      ['fableWeekly', 'F', true]
    ])
  })

  it('omits null session or fableWeekly cleanly while keeping a 2-window group', () => {
    const withoutFable = getClaudeCompactStatusSections({ ...baseClaude, fableWeekly: null })
    expect(withoutFable?.map((s) => s.key)).toEqual(['weekly', 'session'])

    const withoutSession = getClaudeCompactStatusSections({ ...baseClaude, session: null })
    expect(withoutSession?.map((s) => s.key)).toEqual(['weekly', 'fableWeekly'])
  })

  it('returns null when Claude has only 1 window or for non-Claude providers', () => {
    expect(
      getClaudeCompactStatusSections({ ...baseClaude, session: null, fableWeekly: null })
    ).toBeNull()
    expect(
      getClaudeCompactStatusSections({ ...baseClaude, weekly: null, session: null })
    ).toBeNull()
    expect(getClaudeCompactStatusSections({ ...baseClaude, provider: 'codex' })).toBeNull()
  })
})
