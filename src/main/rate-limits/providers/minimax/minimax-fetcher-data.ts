import type {
  ProviderRateLimits,
  RateLimitWindow
} from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { parseUsageNumber } from '../usage-number'

export type MiniMaxUsageItem = {
  model_name?: unknown
  current_interval_remaining_percent?: unknown
  current_interval_used_percent?: unknown
  current_interval_total_percent?: unknown
  start_time?: unknown
  end_time?: unknown
  remains_time?: unknown
  // API percent uses the unboosted weekly base; weekly_boost_permille remains unparsed (handleMiniMaxWeeklyBoost).
  current_weekly_remaining_percent?: unknown
  current_weekly_used_percent?: unknown
  current_weekly_total_percent?: unknown
  weekly_end_time?: unknown
  weekly_remains_time?: unknown
  weekly_boost_permille?: unknown
}

export type MiniMaxUsageSnapshot = {
  modelName: string
  // Older/migrating schemas may omit weekly quota; session remains required.
  session: RateLimitWindow
  weekly: RateLimitWindow | null
}

export type MiniMaxModelList = string | readonly string[] | null | undefined

export function makeMiniMaxUnavailable(error: string): ProviderRateLimits {
  return {
    provider: 'minimax',
    session: null,
    weekly: null,
    updatedAt: Date.now(),
    error,
    status: 'unavailable',
    usageMetadata: { failureKind: 'missing-credentials', source: 'web' }
  }
}

export function makeMiniMaxError(
  error: string,
  failureKind: NonNullable<ProviderRateLimits['usageMetadata']>['failureKind'],
  // Localize credential-expiry guidance by source; raw errors remain English for logs.
  credentialSource?: 'admin-api-key' | 'api-key' | 'session-cookie'
): ProviderRateLimits {
  return {
    provider: 'minimax',
    session: null,
    weekly: null,
    updatedAt: Date.now(),
    error,
    status: 'error',
    usageMetadata: { failureKind, source: 'web', ...(credentialSource ? { credentialSource } : {}) }
  }
}

function clampPercent(value: number): number {
  return Math.max(0, Math.min(100, Math.round(value)))
}

function parseMiniMaxPercent(value: unknown): number | null {
  return parseUsageNumber(typeof value === 'string' ? value.trim().replace(/%$/, '') : value)
}

function parseMiniMaxUsedPercent(
  remainingValue: unknown,
  usedValue: unknown,
  totalValue: unknown
): number | null {
  const remainingPercent = parseMiniMaxPercent(remainingValue)
  if (remainingPercent !== null && remainingPercent >= 0) {
    return clampPercent(100 - remainingPercent)
  }
  const usedPercent = parseMiniMaxPercent(usedValue)
  // Reject missing values and -1 / "-1%" sentinels from token_plan/remains_percent.
  if (usedPercent === null || usedPercent < 0) {
    return null
  }
  const totalPercent = parseMiniMaxPercent(totalValue) ?? 100
  if (totalPercent < 0) {
    return null
  }
  // Unlimited windows (current_interval_status 3) report total "0%"; scale against 100.
  return clampPercent((usedPercent / (totalPercent > 0 ? totalPercent : 100)) * 100)
}

export function parseMiniMaxModels(models: MiniMaxModelList): string[] {
  if (Array.isArray(models)) {
    const parsed = models.map((model) => model.trim()).filter(Boolean)
    return parsed.length > 0 ? parsed : ['general']
  }
  if (typeof models === 'string') {
    const parsed = models
      .split(',')
      .map((model) => model.trim())
      .filter(Boolean)
    return parsed.length > 0 ? parsed : ['general']
  }
  return ['general']
}

// API durations can drift below 5h; label the contracted session window consistently.
const MINIMAX_SESSION_WINDOW_MINUTES = 300
const MINIMAX_WEEKLY_WINDOW_MINUTES = 10080

export function parseMiniMaxUsageItem(value: unknown): MiniMaxUsageSnapshot | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null
  }
  const item: MiniMaxUsageItem = value
  const modelName = typeof item.model_name === 'string' ? item.model_name : null
  const usedPercent = parseMiniMaxUsedPercent(
    item.current_interval_remaining_percent,
    item.current_interval_used_percent,
    item.current_interval_total_percent
  )
  const startTime = parseUsageNumber(item.start_time)
  const endTime = parseUsageNumber(item.end_time)
  if (!modelName || usedPercent === null || startTime === null || endTime === null) {
    return null
  }
  const session: RateLimitWindow = {
    usedPercent,
    windowMinutes: MINIMAX_SESSION_WINDOW_MINUTES,
    resetsAt: endTime,
    resetDescription: null
  }
  const weekly = parseMiniMaxWeeklyWindow(item)
  return { modelName, session, weekly }
}

export function parseMiniMaxWeeklyWindow(item: MiniMaxUsageItem): RateLimitWindow | null {
  const weeklyUsedPercent = parseMiniMaxUsedPercent(
    item.current_weekly_remaining_percent,
    item.current_weekly_used_percent,
    item.current_weekly_total_percent
  )
  if (weeklyUsedPercent === null) {
    return null
  }
  const weeklyEndTime = parseUsageNumber(item.weekly_end_time)
  // weekly_remains_time uses the session remains_time duration units.
  const weeklyRemainsMs = parseUsageNumber(item.weekly_remains_time)
  const resetsAt =
    weeklyEndTime !== null && weeklyEndTime > 0
      ? weeklyEndTime
      : weeklyRemainsMs !== null && weeklyRemainsMs >= 0
        ? Date.now() + weeklyRemainsMs
        : null
  return {
    usedPercent: weeklyUsedPercent,
    windowMinutes: MINIMAX_WEEKLY_WINDOW_MINUTES,
    resetsAt,
    resetDescription: null
  }
}

export function selectMiniMaxSnapshot(
  snapshots: MiniMaxUsageSnapshot[],
  preferredModels: string[]
): MiniMaxUsageSnapshot | null {
  for (const model of preferredModels) {
    const match = snapshots.find((snapshot) => snapshot.modelName === model)
    if (match) {
      return match
    }
  }
  return snapshots.length === 1 ? snapshots[0] : null
}
