import type { Bot } from '../../shared/bot-types'
import type {
  ProviderRateLimits,
  RateLimitWindow
} from '../../shared/agent-usage/rate-limits/rate-limit-types'
import { CURSOR_ON_DEMAND_BUCKET_NAME } from '../../shared/agent-usage/rate-limits/cursor-usage-buckets'
import { STALE_THRESHOLD_MS } from '../rate-limits/service/service-types'

type QuotaBot = { agent: Bot['agent']; model?: string }

export function botQuotaMeter(bot: QuotaBot) {
  switch (bot.agent) {
    case 'claude':
    case 'codex':
    case 'grok':
    case 'cursor':
    case 'antigravity':
      return bot.agent
    case 'opencode':
    case 'opencode2':
      return bot.model?.startsWith('opencode-go/') ? 'opencodeGo' : null
    case 'copilot':
    case 'hermes':
    case 'omp':
    case 'pi':
      return null
  }
}

export function botQuotaIsLow(bot: QuotaBot, reading: ProviderRateLimits, now: number): boolean {
  const meter = botQuotaMeter(bot)
  if (
    !meter ||
    reading.provider !== (meter === 'opencodeGo' ? 'opencode-go' : meter) ||
    reading.status !== 'ok' ||
    !Number.isFinite(reading.updatedAt) ||
    reading.updatedAt > now ||
    now - reading.updatedAt > STALE_THRESHOLD_MS
  ) {
    return false
  }
  const low = (window: RateLimitWindow | undefined | null) =>
    !!window &&
    window.usedPercent > 99 &&
    window.usedPercent <= 100 &&
    (window.resetsAt === null || window.resetsAt > now)
  const model = bot.model?.toLowerCase()
  if (meter === 'antigravity') {
    // agy's rollups include other models, and disabled (unmetered) groups can be absent.
    return (
      !!model &&
      !!reading.buckets?.some((bucket) => {
        const group = bucket.group?.toLowerCase()
        const matches =
          group === model ||
          (group === 'gemini models' && model.startsWith('gemini-')) ||
          (/^(?:third[- ]party|3p) models$/.test(group ?? '') &&
            /^(?:claude-|gpt-|llama-)/.test(model))
        return matches && low(bucket)
      })
    )
  }
  if (
    [reading.session, reading.weekly, reading.monthly].some(low) ||
    (meter === 'claude' && model?.includes('fable') && low(reading.fableWeekly))
  ) {
    return true
  }
  if (meter === 'cursor') {
    const pools = reading.buckets?.filter((bucket) => bucket.name !== CURSOR_ON_DEMAND_BUCKET_NAME)
    if (pools && pools.length >= 2 && pools.every(low)) {
      return true
    }
  }
  return false
}
