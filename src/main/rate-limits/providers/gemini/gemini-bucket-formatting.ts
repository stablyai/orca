import type {
  RateLimitBucket,
  RateLimitWindow
} from '#shared/agent-usage/rate-limits/rate-limit-types'
import { deriveMostConstrainedWindow } from '../../rate-limit-bucket-summary'

export type GeminiQuotaBucket = { remainingFraction: number; resetTime: string; modelId: string }

const TIER_NAMES: Record<string, string> = {
  pro: 'Pro',
  flash: 'Flash',
  'flash-lite': 'Flash Lite'
}

/** Versions and variants of Pro, Flash or Flash Lite share its name; other models keep their own. */
function getBucketName(quotaId: string): string {
  // Google lists each model again as "<model>_vertex".
  const modelId = quotaId.replace(/_.*$/, '')
  const tier = /^gemini-(?:[\d.]+-)?(pro|flash-lite|flash)(?![a-z\d])/i.exec(modelId)?.[1]
  return (
    TIER_NAMES[tier?.toLowerCase() ?? ''] ??
    modelId
      .replace(/^gemini-/i, '')
      .split('-')
      .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
      .join(' ')
  )
}

function buildRateLimitBucket(name: string, b: GeminiQuotaBucket): RateLimitBucket {
  const usedPercent = Math.min(100, Math.max(0, Math.round((1 - b.remainingFraction) * 100)))
  const resetsAtTime = new Date(b.resetTime).getTime()
  return {
    name,
    usedPercent,
    windowMinutes: 60,
    resetsAt: !Number.isNaN(resetsAtTime) ? resetsAtTime : null,
    resetDescription: null
  }
}

/** A tie goes to the later reset: until then one of the two is still used up. */
function isMoreUsed(a: GeminiQuotaBucket, b: GeminiQuotaBucket): boolean {
  return a.remainingFraction === b.remainingFraction
    ? (Date.parse(a.resetTime) || 0) > (Date.parse(b.resetTime) || 0)
    : a.remainingFraction < b.remainingFraction
}

/** One bucket per tier, from its most used model. */
export function buildRateLimitBuckets(quotas: GeminiQuotaBucket[]): RateLimitBucket[] {
  const mostUsed = new Map<string, GeminiQuotaBucket>()
  for (const quota of quotas) {
    const name = getBucketName(quota.modelId)
    const existing = mostUsed.get(name)
    if (!existing || isMoreUsed(quota, existing)) {
      mostUsed.set(name, quota)
    }
  }
  return [...mostUsed].map(([name, quota]) => buildRateLimitBucket(name, quota))
}

export function deriveSessionSummary(buckets: RateLimitBucket[]): RateLimitWindow | null {
  return deriveMostConstrainedWindow(buckets)
}
