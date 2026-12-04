import type { RateLimitWindow } from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import {
  CODEX_MONTHLY_WINDOW_MINUTES,
  CODEX_WEEKLY_WINDOW_MINUTES,
  classifyCodexRateLimitWindows,
  type CodexRateLimitWindowsSnapshot,
  type CodexRateWindowSnapshot
} from './codex-rate-limit-window-classification'

export function mapCodexRateLimitWindow(
  raw: CodexRateWindowSnapshot | null | undefined,
  expectedWindowMinutes: number
): RateLimitWindow | null {
  if (!raw || typeof raw.usedPercent !== 'number' || !Number.isFinite(raw.usedPercent)) {
    return null
  }
  let resetDescription: string | null = null
  let resetsAt: number | null = null

  if (typeof raw.resetsAt === 'number' && Number.isFinite(raw.resetsAt) && raw.resetsAt > 0) {
    // Codex reset epochs use seconds.
    const date = new Date(raw.resetsAt * 1000)
    if (!Number.isNaN(date.getTime())) {
      resetsAt = date.getTime()
      const now = new Date()
      const isToday = date.toDateString() === now.toDateString()
      resetDescription = isToday
        ? date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
        : date.toLocaleDateString(undefined, {
            weekday: 'short',
            hour: 'numeric',
            minute: '2-digit'
          })
    }
  }

  return {
    usedPercent: Math.min(100, Math.max(0, raw.usedPercent)),
    // Normalize the one-minute duration drift in older app-server builds.
    windowMinutes: expectedWindowMinutes,
    resetsAt,
    resetDescription
  }
}

export function mapCodexWeeklyWindow(
  raw: CodexRateWindowSnapshot | null,
  displayMinutes = CODEX_WEEKLY_WINDOW_MINUTES
): RateLimitWindow | null {
  const window = mapCodexRateLimitWindow(raw, displayMinutes)
  if (
    window &&
    (typeof raw?.windowDurationMins !== 'number' ||
      Math.abs(raw.windowDurationMins - CODEX_WEEKLY_WINDOW_MINUTES) > 1)
  ) {
    window.durationEstimated = true
  }
  return window
}

export function mapCodexWeeklyBucket(name: string, snapshot: CodexRateLimitWindowsSnapshot) {
  const window = mapCodexWeeklyWindow(classifyCodexRateLimitWindows(snapshot).weekly)
  return window && !window.durationEstimated ? [{ name, ...window }] : []
}

export function mapCodexIndividualLimitWindow(
  raw: CodexRateLimitWindowsSnapshot['individualLimit']
): RateLimitWindow | null {
  if (typeof raw?.remainingPercent !== 'number' || !Number.isFinite(raw.remainingPercent)) {
    return null
  }
  return mapCodexRateLimitWindow(
    { usedPercent: 100 - raw.remainingPercent, resetsAt: raw.resetsAt },
    CODEX_MONTHLY_WINDOW_MINUTES
  )
}
