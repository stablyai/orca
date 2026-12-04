import { DEFAULT_BOT_QUOTA_PAUSE_PERCENT } from '../../shared/bots/bot-quota-pause-settings'
import type { Bot } from '../../shared/bot-types'
import type {
  ProviderRateLimits,
  RateLimitWindow
} from '../../shared/agent-usage/rate-limits/rate-limit-types'
import { CURSOR_ON_DEMAND_BUCKET_NAME } from '../../shared/agent-usage/rate-limits/cursor-usage-buckets'
import { STALE_THRESHOLD_MS } from '../rate-limits/service/service-types'

type QuotaBot = Pick<Bot, 'agent' | 'quotaPauseEnabled' | 'quotaPausePercent'> & { model?: string }

export function botQuotaMeter(bot: QuotaBot) {
  if (bot.agent === 'opencode' || bot.agent === 'opencode2') {
    return bot.model?.startsWith('opencode-go/') ? 'opencodeGo' : null
  }
  const metered = ['claude', 'codex', 'grok', 'kimi', 'cursor', 'antigravity'] as const
  return metered.find((agent) => agent === bot.agent) ?? null
}

export function botQuotaHasWindow(
  bot: QuotaBot,
  reading: ProviderRateLimits,
  now: number,
  accepts: (used: number) => boolean = () => true
): boolean {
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
  const matchesWindow = (window: RateLimitWindow | undefined | null) =>
    !!window &&
    window.usedPercent >= 0 &&
    accepts(window.usedPercent) &&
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
        return matches && matchesWindow(bucket)
      })
    )
  }
  if (
    [reading.session, reading.weekly, reading.monthly].some(matchesWindow) ||
    (meter === 'claude' && model?.includes('fable') && matchesWindow(reading.fableWeekly))
  ) {
    return true
  }
  if (meter === 'cursor') {
    const pools = reading.buckets?.filter((bucket) => bucket.name !== CURSOR_ON_DEMAND_BUCKET_NAME)
    if (pools && pools.length >= 2 && pools.every(matchesWindow)) {
      return true
    }
  }
  return false
}

export function botQuotaIsLow(bot: QuotaBot, reading: ProviderRateLimits, now: number): boolean {
  const threshold = bot.quotaPausePercent ?? DEFAULT_BOT_QUOTA_PAUSE_PERCENT
  return (
    bot.quotaPauseEnabled !== false &&
    botQuotaHasWindow(bot, reading, now, (used) => used > 100 - threshold)
  )
}
