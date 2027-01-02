import type { Translate } from '@/i18n/use-translate'
import { formatUiNarrowDurationFromSeconds } from '@/i18n/relative-time-format'
import { formatCost, formatTokens } from '../usage-formatters'
import type { UsageTotals } from './bot-usage-model'

export function botUsageLabels(t: Translate) {
  return {
    parts: {
      input: t('stats.botUsage.input', 'Uncached input'),
      cacheRead: t('auto.components.stats.ClaudeUsageDailyChart.61c58f8976', 'Cache read'),
      cacheWrite: t('auto.components.stats.ClaudeUsageDailyChart.2a6360c7cb', 'Cache write'),
      output: t('auto.components.stats.ClaudeUsageDailyChart.7d2efeff5e', 'Output')
    },
    origins: {
      manual: t('stats.botUsage.direct', 'Direct message'),
      connector: t('stats.botUsage.connector', 'Connector message'),
      automation: t('stats.botUsage.automation', 'Automation'),
      maintenance: t('stats.botUsage.maintenance', 'Maintenance'),
      worker: t('stats.botUsage.worker', 'Worker'),
      report: t('stats.botUsage.report', 'Report'),
      question: t('stats.botUsage.question', 'Bot request'),
      reply: t('stats.botUsage.reply', 'Reply'),
      item: t('stats.botUsage.item', 'Item'),
      unassigned: t('stats.botUsage.unassigned', 'Unassigned')
    },
    outcome: {
      success: t('stats.botUsage.completed', 'Completed'),
      failed: t('stats.botUsage.failed', 'Failed'),
      cancelled: t('stats.botUsage.cancelled', 'Cancelled'),
      running: t('stats.botUsage.running', 'Running'),
      unknown: t('stats.botUsage.unknown', 'Unknown'),
      skipped: t('stats.botUsage.skipped', 'Skipped'),
      precheck: t('stats.botUsage.precheck', 'Skipped by precheck'),
      notStarted: t('stats.botUsage.notStarted', 'Failed before launch')
    },
    gap: {
      unsupported: t('stats.botUsage.unsupported', 'Unsupported'),
      ambiguous: t('stats.botUsage.ambiguous', 'Ambiguous'),
      disabled: t('stats.botUsage.disabled', 'Tracking off'),
      unmatched: t('stats.botUsage.unmatched', 'No matching receipt'),
      partial: t('stats.botUsage.partial', 'Partial'),
      unavailable: t('stats.botUsage.unavailable', 'Unavailable')
    },
    retry: t('stats.botUsage.retry', 'Retry'),
    modes: {
      request: t('stats.botUsage.requests', 'By request'),
      chat: t('stats.botUsage.chats', 'By chat'),
      schedule: t('stats.botUsage.schedules', 'By automation')
    },
    chat: t('stats.botUsage.chat', 'Chat'),
    request: t('stats.botUsage.request', 'Request'),
    reasoning: t('stats.botUsage.reasoning', 'Reasoning within output'),
    turnTime: t('stats.botUsage.turnTime', 'Turn duration'),
    queue: t('stats.botUsage.queue', 'Queued'),
    approval: t('stats.botUsage.approval', 'Approval open'),
    retryGap: t('stats.botUsage.retryGap', 'Gap before retry'),
    trigger: {
      scheduled: t('stats.botUsage.scheduled', 'Scheduled'),
      manual: t('stats.botUsage.manual', 'Manual'),
      event: t('stats.botUsage.event', 'Event')
    },
    attempt: t('stats.botUsage.attempt', 'Attempt'),
    more: t('stats.botUsage.more', 'Show more')
  }
}

export type BotUsageLabels = ReturnType<typeof botUsageLabels>

export function elapsed(ms: number, locale: string) {
  return formatUiNarrowDurationFromSeconds(Math.round(ms / 1000), locale)
}

export function usageCost(totals: UsageTotals, locale: string) {
  return totals.usd === null
    ? '—'
    : formatCost(totals.usd, locale) + (totals.missingPrice ? '*' : '')
}

export function tokenCount(totals: UsageTotals, locale: string) {
  return totals.measured + totals.partial === 0 ? '—' : formatTokens(totals.tokens, locale)
}
