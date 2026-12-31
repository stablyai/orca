import { formatUsageLimitResetClock } from '#shared/agent-session/failures/agent-session-usage-limit'
import { CODEX_MONTHLY_WINDOW_MINUTES } from '#shared/agent-usage/rate-limits/codex-window-minutes'
import type { RateLimitWindow } from '#shared/agent-usage/rate-limits/rate-limit-types'
import {
  resolveCodexWindowMinutes,
  type CodexRateLimitWindowsSnapshot,
  type CodexRateWindowSnapshot
} from './codex-rate-limit-window-classification'

export function mapCodexRateLimitWindow(
  raw: CodexRateWindowSnapshot | null | undefined,
  fallbackWindowMinutes: number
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
    windowMinutes: resolveCodexWindowMinutes(raw.windowDurationMins, fallbackWindowMinutes),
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
