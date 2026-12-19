import { formatUsageLimitResetClock } from '../../../../shared/agent-session/failures/agent-session-usage-limit'
import type { RateLimitWindow } from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import {
  CODEX_MONTHLY_WINDOW_MINUTES,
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
      resetDescription = formatUsageLimitResetClock(resetsAt, Date.now(), undefined, {
        short: true
      })
    }
  }

  return {
    usedPercent: Math.min(100, Math.max(0, raw.usedPercent)),
    // Normalize the one-minute duration drift in older app-server builds.
    windowMinutes: expectedWindowMinutes,
    ...(raw.windowDurationMins !== expectedWindowMinutes
      ? {
          reportedWindowMinutes:
            typeof raw.windowDurationMins === 'number' ? raw.windowDurationMins : null
        }
      : {}),
    resetsAt,
    resetDescription
  }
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
