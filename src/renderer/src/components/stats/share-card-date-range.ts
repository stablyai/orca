import { getIntlLocale, translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'

export function formatDateRange(
  range: string,
  intlLocale: string = getIntlLocale(),
  t: Translate = translate
): string {
  const now = new Date()
  const end = now.toLocaleDateString(intlLocale, {
    month: 'short',
    day: 'numeric',
    year: 'numeric'
  })
  if (range === 'all') {
    return t('auto.components.stats.share.card.utils.throughDate', 'Through {{date}}', {
      date: end
    })
  }
  const days = Number.parseInt(range)
  if (Number.isNaN(days)) {
    return end
  }
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate() - (days - 1))
  const startStr = start.toLocaleDateString(intlLocale, { month: 'short', day: 'numeric' })
  return `${startStr} – ${end}`
}

// Same labels as the usage panes' range picker, so the card reads like the pane it came from.
export const RANGE_LABELS: Record<string, string> = {
  get '7d'() {
    return translate('auto.components.stats.ClaudeUsagePane.rangeLast7Days', 'Last 7 days')
  },
  get '30d'() {
    return translate('auto.components.stats.ClaudeUsagePane.rangeLast30Days', 'Last 30 days')
  },
  get '90d'() {
    return translate('auto.components.stats.ClaudeUsagePane.rangeLast90Days', 'Last 90 days')
  },
  get all() {
    return translate('auto.components.stats.ClaudeUsagePane.rangeAllTime', 'All time')
  }
}
