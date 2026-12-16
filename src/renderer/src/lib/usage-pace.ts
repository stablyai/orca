import type { CSSProperties } from 'react'
import type {
  ProviderRateLimits,
  RateLimitWindow
} from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { formatWindowLabel } from '../../../shared/agent-usage/rate-limits/rate-limit-window-label'
import type { UsagePercentageDisplay } from '../../../shared/agent-usage/display/usage-percentage-display'

const MINUTE_MS = 60_000
const EXHAUSTED_REMAINING_THRESHOLD = 0.5
const WARNING_DELTA_THRESHOLD = 8
const CRITICAL_DELTA_THRESHOLD = 18

export type UsagePaceBand =
  | 'exhausted'
  | 'critical'
  | 'warning'
  | 'elevated'
  | 'on-pace'
  | 'surplus'
  | 'strong-surplus'
  | 'unknown'

export type UsagePaceColor = {
  band: UsagePaceBand
  hue: number
  barColor: string
  barColorEnd: string
  textColorDark: string
  textColorLight: string
}

export type UsagePaceMetrics = {
  usedPercent: number
  remainingPercent: number
  remainingTimePercent: number | null
  elapsedPercent: number | null
  surplusDelta: number | null
  hasSchedule: boolean
  isExpired: boolean
  color: UsagePaceColor
}

export type ClaudeCompactSectionSpec = {
  key: 'weekly' | 'session' | 'fableWeekly'
  window: RateLimitWindow
  label: string
  labelFirst: boolean
  alwaysShowLabel: boolean
}

export type UsagePaceTextCssVars = CSSProperties & {
  '--usage-pace-light': string
  '--usage-pace-dark': string
}

type ColorStop = {
  value: number
  h: number
  s: number
  l: number
}

// Continuous HSL spectrum over surplusDelta = remainingPercent - remainingTimePercent:
// Deep Red (strong deficit) -> Red-Orange -> Orange -> Amber -> Yellow-Green (on pace) -> Lime -> Green -> Emerald -> Turquoise (strong surplus).
export const SURPLUS_DELTA_STOPS: readonly ColorStop[] = [
  { value: -38, h: 0, s: 84, l: 49 },
  { value: -24, h: 14, s: 90, l: 51 },
  { value: -14, h: 30, s: 94, l: 51 },
  { value: -6, h: 47, s: 92, l: 50 },
  { value: 0, h: 66, s: 74, l: 47 },
  { value: 3, h: 96, s: 66, l: 46 },
  { value: 10, h: 134, s: 68, l: 45 },
  { value: 22, h: 156, s: 74, l: 44 },
  { value: 40, h: 172, s: 78, l: 42 }
]

// Fallback continuous spectrum when no reset schedule exists, indexed by remainingPercent (0..100).
const UNSCHEDULED_REMAINING_STOPS: readonly ColorStop[] = [
  { value: 5, h: 4, s: 84, l: 49 },
  { value: 20, h: 28, s: 92, l: 51 },
  { value: 40, h: 58, s: 82, l: 48 },
  { value: 65, h: 120, s: 66, l: 45 },
  { value: 100, h: 162, s: 74, l: 43 }
]

export function clampPercent(value: number): number {
  if (!Number.isFinite(value)) {
    return 0
  }
  return Math.min(100, Math.max(0, value))
}

function round1(value: number): number {
  return Math.round(value * 10) / 10
}

function clampRange(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) {
    return min
  }
  return Math.min(max, Math.max(min, value))
}

function interpolateStops(
  value: number,
  stops: readonly ColorStop[]
): { h: number; s: number; l: number } {
  const first = stops[0]!
  const last = stops.at(-1)!
  if (value <= first.value) {
    return { h: first.h, s: first.s, l: first.l }
  }
  if (value >= last.value) {
    return { h: last.h, s: last.s, l: last.l }
  }

  for (let i = 0; i < stops.length - 1; i++) {
    const a = stops[i]!
    const b = stops[i + 1]!
    if (value >= a.value && value <= b.value) {
      const span = b.value - a.value
      const t = span === 0 ? 0 : (value - a.value) / span
      return {
        h: a.h + (b.h - a.h) * t,
        s: a.s + (b.s - a.s) * t,
        l: a.l + (b.l - a.l) * t
      }
    }
  }

  return { h: last.h, s: last.s, l: last.l }
}

function makeHslPalette(h: number, s: number, l: number): Omit<UsagePaceColor, 'band'> {
  const hr = Math.round(h)
  const sr = Math.round(s)
  const lr = Math.round(l)
  const endLight = Math.round(clampRange(l + 6, 32, 66))
  // Tuned for legible contrast on both dark and light surfaces.
  const darkL = hr >= 42 && hr <= 100 ? 70 : 72
  const lightL = hr >= 42 && hr <= 85 ? 30 : 34
  const lightS = Math.min(92, Math.max(58, sr))

  return {
    hue: hr,
    barColor: `hsl(${hr} ${sr}% ${lr}%)`,
    barColorEnd: `hsl(${hr} ${Math.min(96, sr + 4)}% ${endLight}%)`,
    textColorDark: `hsl(${hr} ${Math.min(94, sr + 6)}% ${darkL}%)`,
    textColorLight: `hsl(${hr} ${lightS}% ${lightL}%)`
  }
}

export function computeUsagePaceColor(
  remainingPercent: number,
  surplusDelta: number | null
): UsagePaceColor {
  const clampedRemaining = clampPercent(remainingPercent)

  // Exhausted (0% left / 100% used) -> distinct violet/purple.
  if (clampedRemaining <= EXHAUSTED_REMAINING_THRESHOLD) {
    return {
      band: 'exhausted',
      hue: 274,
      barColor: 'hsl(274 76% 54%)',
      barColorEnd: 'hsl(274 82% 62%)',
      textColorDark: 'hsl(278 90% 78%)',
      textColorLight: 'hsl(274 74% 38%)'
    }
  }

  if (surplusDelta !== null && Number.isFinite(surplusDelta)) {
    const hsl = interpolateStops(surplusDelta, SURPLUS_DELTA_STOPS)
    const palette = makeHslPalette(hsl.h, hsl.s, hsl.l)
    let band: UsagePaceBand
    if (surplusDelta <= -CRITICAL_DELTA_THRESHOLD) {
      band = 'critical'
    } else if (surplusDelta <= -WARNING_DELTA_THRESHOLD) {
      band = 'warning'
    } else if (surplusDelta <= -4) {
      band = 'elevated'
    } else if (surplusDelta < 3) {
      band = 'on-pace'
    } else if (surplusDelta < 15) {
      band = 'surplus'
    } else {
      band = 'strong-surplus'
    }
    return { band, ...palette }
  }

  const hsl = interpolateStops(clampedRemaining, UNSCHEDULED_REMAINING_STOPS)
  const palette = makeHslPalette(hsl.h, hsl.s, hsl.l)
  let band: UsagePaceBand = 'unknown'
  if (clampedRemaining <= 15) {
    band = 'critical'
  } else if (clampedRemaining <= 35) {
    band = 'warning'
  } else if (clampedRemaining >= 75) {
    band = 'surplus'
  }
  return { band, ...palette }
}

export function evaluateUsagePace(
  window: Pick<RateLimitWindow, 'usedPercent' | 'windowMinutes' | 'resetsAt'>,
  nowMs: number = Date.now()
): UsagePaceMetrics {
  const usedPercent = round1(clampPercent(window.usedPercent))
  const remainingPercent = round1(clampPercent(100 - usedPercent))
  const windowMinutes =
    typeof window.windowMinutes === 'number' &&
    Number.isFinite(window.windowMinutes) &&
    window.windowMinutes > 0
      ? window.windowMinutes
      : 0
  const windowMs = windowMinutes > 0 ? windowMinutes * MINUTE_MS : null
  const hasValidReset =
    typeof window.resetsAt === 'number' && Number.isFinite(window.resetsAt) && window.resetsAt > 0
  const hasSchedule = hasValidReset && windowMs !== null

  let remainingTimePercent: number | null = null
  let elapsedPercent: number | null = null
  let isExpired = false

  if (hasSchedule && windowMs !== null && window.resetsAt !== null) {
    const remainingMs = window.resetsAt - nowMs
    if (remainingMs <= 0) {
      isExpired = true
      remainingTimePercent = 0
      elapsedPercent = 100
    } else {
      remainingTimePercent = round1(clampPercent((remainingMs / windowMs) * 100))
      elapsedPercent = round1(clampPercent(100 - remainingTimePercent))
    }
  }

  const surplusDelta =
    remainingTimePercent !== null ? round1(remainingPercent - remainingTimePercent) : null
  const color = computeUsagePaceColor(remainingPercent, surplusDelta)

  return {
    usedPercent,
    remainingPercent,
    remainingTimePercent,
    elapsedPercent,
    surplusDelta,
    hasSchedule,
    isExpired,
    color
  }
}

/**
 * Position of the white vertical reset marker along the bar (0..100%).
 * - Remaining mode (tank countdown): 100% at window start -> 0% at reset (right-to-left).
 * - Used mode: 0% at window start -> 100% at reset (left-to-right).
 */
export function getUsagePaceBarMarkerPercent(
  pace: UsagePaceMetrics,
  display: UsagePercentageDisplay
): number | null {
  if (!pace.hasSchedule) {
    return null
  }
  return display === 'remaining' ? pace.remainingTimePercent : pace.elapsedPercent
}

export function formatUsagePaceDelta(surplusDelta: number | null): string | null {
  if (surplusDelta === null || !Number.isFinite(surplusDelta)) {
    return null
  }
  const rounded = Math.round(surplusDelta)
  if (rounded === 0) {
    return '±0%'
  }
  return rounded > 0 ? `+${rounded}%` : `${rounded}%`
}

export function getUsagePaceTextStyle(color: UsagePaceColor): UsagePaceTextCssVars {
  return {
    '--usage-pace-light': color.textColorLight,
    '--usage-pace-dark': color.textColorDark
  }
}

export function getUsagePaceBarFillStyle(
  color: UsagePaceColor,
  widthPercent: number
): CSSProperties {
  return {
    width: `${clampPercent(widthPercent)}%`,
    backgroundColor: color.barColor,
    backgroundImage: `linear-gradient(90deg, ${color.barColor}, ${color.barColorEnd})`
  }
}

/**
 * Compact status-bar grouping for Claude: shows weekly + 5h session + Fable together in one
 * recognizable group (e.g. `83% · 5h 100% · F 91%`), omitting null windows.
 * Returns null when fewer than 2 windows exist so single-window chips keep standard behavior.
 */
export function getClaudeCompactStatusSections(
  p: ProviderRateLimits
): ClaudeCompactSectionSpec[] | null {
  if (p.provider !== 'claude') {
    return null
  }
  const sections: ClaudeCompactSectionSpec[] = []
  if (p.weekly) {
    sections.push({
      key: 'weekly',
      window: p.weekly,
      label: '',
      labelFirst: false,
      alwaysShowLabel: false
    })
  }
  if (p.session) {
    sections.push({
      key: 'session',
      window: p.session,
      label: p.session.windowMinutes > 0 ? formatWindowLabel(p.session.windowMinutes) : '5h',
      labelFirst: true,
      alwaysShowLabel: true
    })
  }
  if (p.fableWeekly) {
    sections.push({
      key: 'fableWeekly',
      window: p.fableWeekly,
      label: 'F',
      labelFirst: true,
      alwaysShowLabel: true
    })
  }
  return sections.length >= 2 ? sections : null
}
