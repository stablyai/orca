import type { ExternalUsageProvider } from '#shared/agent-usage/rate-limits/external-usage-source-types'
import type { RateLimitWindow } from '#shared/agent-usage/rate-limits/rate-limit-types'
import { selectAntigravitySummaryBuckets } from '#shared/agent-usage/rate-limits/antigravity-usage-buckets'
import { deriveMostConstrainedWindow } from '../../rate-limit-bucket-summary'
import type { AntigravityUsageBucket } from '../antigravity/antigravity-usage-response'
import {
  describeJsonValue,
  extractExternalAccountLabel,
  parseExternalUsageJson,
  normalizeExternalPlanType,
  parseExternalTimestampMs,
  type NormalizedExternalUsageEntry
} from './external-usage-types'

const SESSION_MINUTES = 300
const WEEKLY_MINUTES = 10_080

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function normalizeProvider(raw: unknown): ExternalUsageProvider | null {
  if (raw === 'claude' || raw === 'codex' || raw === 'antigravity') {
    return raw
  }
  return null
}

function parseWindow(raw: unknown, defaultMinutes: number): RateLimitWindow | null {
  if (!isRecord(raw)) {
    return null
  }
  const pct = typeof raw.usedPercent === 'number' ? raw.usedPercent : raw.percent
  if (typeof pct !== 'number' || !Number.isFinite(pct)) {
    return null
  }
  const windowMinutes =
    typeof raw.windowMinutes === 'number' &&
    Number.isFinite(raw.windowMinutes) &&
    raw.windowMinutes > 0
      ? Math.round(raw.windowMinutes)
      : defaultMinutes
  return {
    usedPercent: Math.min(100, Math.max(0, pct)),
    windowMinutes,
    resetsAt: parseExternalTimestampMs(raw.resetsAt ?? raw.resetAt),
    resetDescription: typeof raw.resetDescription === 'string' ? raw.resetDescription : null
  }
}

function parseBuckets(raw: unknown): AntigravityUsageBucket[] {
  if (!Array.isArray(raw)) {
    return []
  }
  const buckets: AntigravityUsageBucket[] = []
  for (const item of raw) {
    if (!isRecord(item)) {
      continue
    }
    const id = typeof item.id === 'string' ? item.id.trim() : ''
    const win = parseWindow(item, 0)
    if (!id || !win) {
      continue
    }
    const name = typeof item.name === 'string' && item.name.trim() ? item.name.trim() : id
    buckets.push({
      id,
      name,
      ...(typeof item.group === 'string' && item.group.trim() ? { group: item.group.trim() } : {}),
      ...(typeof item.windowName === 'string' && item.windowName.trim()
        ? { windowName: item.windowName.trim() }
        : {}),
      usedPercent: win.usedPercent,
      windowMinutes: win.windowMinutes,
      resetsAt: win.resetsAt,
      resetDescription: win.resetDescription
    })
  }
  return buckets
}

function parseOneEntry(
  raw: Record<string, unknown>,
  index: number
): NormalizedExternalUsageEntry | null {
  const provider = normalizeProvider(raw.provider)
  if (!provider) {
    return null
  }
  const id =
    typeof raw.id === 'string' && raw.id.trim()
      ? raw.id.trim()
      : typeof raw.account === 'string' && raw.account.trim()
        ? raw.account.trim()
        : `${provider}:${index}`
  const accountLabel =
    typeof raw.account === 'string' && raw.account.trim()
      ? raw.account.trim()
      : typeof raw.accountLabel === 'string' && raw.accountLabel.trim()
        ? raw.accountLabel.trim()
        : extractExternalAccountLabel(id)
  const buckets = parseBuckets(raw.buckets)
  let session = parseWindow(raw.session, SESSION_MINUTES)
  let weekly = parseWindow(raw.weekly, WEEKLY_MINUTES)
  if (provider === 'antigravity' && buckets.length > 0 && !session && !weekly) {
    const summary = selectAntigravitySummaryBuckets(buckets)
    session = deriveMostConstrainedWindow(
      summary.filter((b) => b.windowMinutes === SESSION_MINUTES)
    )
    weekly = deriveMostConstrainedWindow(summary.filter((b) => b.windowMinutes === WEEKLY_MINUTES))
  }
  const status: 'ready' | 'error' = raw.status === 'error' ? 'error' : 'ready'
  return {
    provider,
    id,
    accountLabel,
    displayName:
      typeof raw.displayName === 'string' && raw.displayName.trim()
        ? raw.displayName.trim()
        : (accountLabel ?? id),
    status,
    error: typeof raw.error === 'string' && raw.error.trim() ? raw.error.trim() : null,
    fetchedAtMs: parseExternalTimestampMs(raw.fetchedAt ?? raw.updatedAt),
    planType: normalizeExternalPlanType(raw.planType ?? raw.plan),
    session,
    weekly,
    fableWeekly: parseWindow(raw.fableWeekly, WEEKLY_MINUTES),
    buckets
  }
}

/** Parses the open `orca-v1` external usage JSON contract (`{ version: 1, entries: [...] }` or single entry). */
export function parseOrcaV1ExternalUsage(rawJson: string): NormalizedExternalUsageEntry[] {
  const parsed = parseExternalUsageJson(rawJson, 'orca-v1')
  if (!isRecord(parsed)) {
    throw new Error(
      `External usage output must be a JSON object (orca-v1: { "version": 1, "entries": [...] }), got ${describeJsonValue(parsed)}.`
    )
  }
  if (Array.isArray(parsed.entries)) {
    const entries: NormalizedExternalUsageEntry[] = []
    parsed.entries.forEach((item, index) => {
      if (!isRecord(item)) {
        return
      }
      const normalized = parseOneEntry(item, index)
      if (normalized) {
        entries.push(normalized)
      }
    })
    return entries
  }
  const single = parseOneEntry(parsed, 0)
  return single ? [single] : []
}
