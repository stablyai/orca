import type { ExternalUsageProvider } from '#shared/agent-usage/rate-limits/external-usage-source-types'
import type { RateLimitWindow } from '#shared/agent-usage/rate-limits/rate-limit-types'
import { selectAntigravitySummaryBuckets } from '#shared/agent-usage/rate-limits/antigravity-usage-buckets'
import { deriveMostConstrainedWindow } from '../../rate-limit-bucket-summary'
import type { AntigravityUsageBucket } from '../antigravity/antigravity-usage-response'
import {
  describeJsonValue,
  extractExternalAccountLabel,
  normalizeExternalPlanType,
  parseExternalUsageJson,
  parseExternalTimestampMs,
  type NormalizedExternalUsageEntry
} from './external-usage-types'

type RawMetric = { label?: unknown; percent?: unknown; reset_at?: unknown; window_secs?: unknown }

const SESSION_MINUTES = 300
const WEEKLY_MINUTES = 10_080

function mapBrand(raw: unknown): ExternalUsageProvider | null {
  if (raw === 'anthropic') {
    return 'claude'
  }
  if (raw === 'openai') {
    return 'codex'
  }
  if (raw === 'antigravity') {
    return 'antigravity'
  }
  return null
}

function toWindow(metric: RawMetric, defaultMinutes: number): RateLimitWindow | null {
  if (typeof metric.percent !== 'number' || !Number.isFinite(metric.percent)) {
    return null
  }
  const secs =
    typeof metric.window_secs === 'number' &&
    Number.isFinite(metric.window_secs) &&
    metric.window_secs > 0
      ? metric.window_secs
      : null
  return {
    usedPercent: Math.min(100, Math.max(0, metric.percent)),
    windowMinutes: secs ? Math.round(secs / 60) : defaultMinutes,
    resetsAt: parseExternalTimestampMs(metric.reset_at),
    resetDescription: null
  }
}

function parseAntigravityMetrics(rawMetrics: RawMetric[]): {
  buckets: AntigravityUsageBucket[]
  session: RateLimitWindow | null
  weekly: RateLimitWindow | null
} {
  const buckets: AntigravityUsageBucket[] = []
  for (const metric of rawMetrics) {
    const win = toWindow(metric, 0)
    if (!win) {
      continue
    }
    const label = typeof metric.label === 'string' ? metric.label : ''
    const secs = typeof metric.window_secs === 'number' ? metric.window_secs : null
    const isGemini = /gemini/i.test(label)
    const group = isGemini ? 'Gemini models' : 'Claude / GPT'
    const prefix = isGemini ? 'gemini' : '3p'
    const is5h = secs === 18_000 || /5\s*h/i.test(label)
    const isWeekly = secs === 604_800 || /semana|week|7d/i.test(label)
    const suffix = is5h ? '5h' : isWeekly ? 'weekly' : 'other'
    buckets.push({
      id: `${prefix}-${suffix}`,
      name: `${group} · ${is5h ? '5h' : isWeekly ? 'Weekly' : label || 'Usage'}`,
      group,
      windowName: is5h ? '5h' : isWeekly ? 'weekly' : label || undefined,
      usedPercent: win.usedPercent,
      windowMinutes: is5h ? SESSION_MINUTES : isWeekly ? WEEKLY_MINUTES : win.windowMinutes,
      resetsAt: win.resetsAt,
      resetDescription: null
    })
  }
  const summary = selectAntigravitySummaryBuckets(buckets)
  return {
    buckets,
    session: deriveMostConstrainedWindow(
      summary.filter((b) => b.windowMinutes === SESSION_MINUTES)
    ),
    weekly: deriveMostConstrainedWindow(summary.filter((b) => b.windowMinutes === WEEKLY_MINUTES))
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function toRawMetric(value: unknown): RawMetric | null {
  return isRecord(value) ? value : null
}

/** Optional adapter for `ai-usagebar usage --json` output format. */
export function parseAiUsagebarExternalUsage(rawJson: string): NormalizedExternalUsageEntry[] {
  const parsed = parseExternalUsageJson(rawJson, 'ai-usagebar')
  if (!isRecord(parsed) || !Array.isArray(parsed.entries)) {
    throw new Error(
      `External usage output must be an ai-usagebar JSON object with an "entries" array, got ${describeJsonValue(parsed)}.`
    )
  }
  const entries: NormalizedExternalUsageEntry[] = []
  for (const item of parsed.entries) {
    if (!isRecord(item)) {
      continue
    }
    const provider = mapBrand(item.brand)
    if (!provider || typeof item.id !== 'string' || !item.id.trim()) {
      continue
    }
    const id = item.id.trim()
    const metrics: RawMetric[] = []
    if (Array.isArray(item.metrics)) {
      for (const candidate of item.metrics) {
        const m = toRawMetric(candidate)
        if (m) {
          metrics.push(m)
        }
      }
    }
    let session: RateLimitWindow | null = null
    let weekly: RateLimitWindow | null = null
    let fableWeekly: RateLimitWindow | null = null
    let buckets: AntigravityUsageBucket[] = []
    if (provider === 'antigravity') {
      const agy = parseAntigravityMetrics(metrics)
      buckets = agy.buckets
      session = agy.session
      weekly = agy.weekly
    } else {
      for (const metric of metrics) {
        const label = typeof metric.label === 'string' ? metric.label : ''
        const secs = typeof metric.window_secs === 'number' ? metric.window_secs : null
        if (provider === 'claude' && /fable/i.test(label)) {
          fableWeekly = toWindow(metric, WEEKLY_MINUTES)
        } else if (secs === 604_800 || /weekly|7d/i.test(label)) {
          weekly = toWindow(metric, WEEKLY_MINUTES)
        } else if (secs === 18_000 || /5h|session|codex/i.test(label)) {
          session = toWindow(metric, SESSION_MINUTES)
        }
      }
    }
    entries.push({
      provider,
      id,
      accountLabel: extractExternalAccountLabel(id),
      displayName: typeof item.display_name === 'string' ? item.display_name.trim() : id,
      status: item.status === 'ready' ? 'ready' : 'error',
      error: typeof item.error === 'string' && item.error.trim() ? item.error.trim() : null,
      fetchedAtMs: parseExternalTimestampMs(item.fetched_at),
      planType: normalizeExternalPlanType(item.plan),
      session,
      weekly,
      fableWeekly,
      buckets
    })
  }
  return entries
}
