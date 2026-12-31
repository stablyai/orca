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

/** Every version of Pro, Flash or Flash Lite shares its tier's name; other models keep their own. */
function getBucketName(modelId: string): string {
  const tier = /^gemini-[\d.]+-(pro|flash-lite|flash)(?:-preview.*)?$/i.exec(modelId)?.[1]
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

/** One bucket per tier, from its most used model. */
export function buildRateLimitBuckets(quotas: GeminiQuotaBucket[]): RateLimitBucket[] {
  const mostUsed = new Map<string, GeminiQuotaBucket>()
  for (const quota of quotas) {
    const name = getBucketName(quota.modelId)
    const existing = mostUsed.get(name)
    if (!existing || quota.remainingFraction < existing.remainingFraction) {
      mostUsed.set(name, quota)
    }
  }
  return [...mostUsed].map(([name, quota]) => buildRateLimitBucket(name, quota))
}

export function deriveSessionSummary(buckets: RateLimitBucket[]): RateLimitWindow | null {
  return deriveMostConstrainedWindow(buckets)
}
