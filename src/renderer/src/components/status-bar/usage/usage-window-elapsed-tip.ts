import type { Translate } from '@/i18n/use-translate'
import { formatRunOutTimestamp, type UsageDetailsWindowPool } from './usage-details-model'

export type WindowElapsedTip = { verdict: string | null; facts: string; outcome: string | null }

// Why: one place for the ring tick wording so it is easy to revise; each line must fit without wrapping.
export function buildWindowElapsedTip(options: {
  wp: UsageDetailsWindowPool
  elapsedShare: number
  loading: boolean
  now: number
  intlLocale: string
  t: Translate
}): WindowElapsedTip | null {
  const { wp, elapsedShare, loading, now, intlLocale, t } = options
  if (!wp.pool) {
    return null
  }
  const minutes = wp.windowMinutes
  const window =
    minutes === 10_080
      ? t('auto.components.status.bar.UsageDetails.theWeek', 'the week')
      : minutes >= 40_320
        ? t('auto.components.status.bar.UsageDetails.theMonth', 'the month')
        : minutes >= 2_880
          ? t('auto.components.status.bar.UsageDetails.theDaysWindow', 'the {{days}}-day window', {
              days: Math.round(minutes / 1440)
            })
          : t(
              'auto.components.status.bar.UsageDetails.theHoursWindow',
              'the {{hours}}-hour window',
              {
                hours: Math.max(1, Math.round(minutes / 60))
              }
            )
  // Why: the caption hides its estimate while accounts load, so the verdict waits too.
  const estimate = loading ? null : wp.estimate
  // Why: round apart so "Running fast" never shows equal numbers.
  const out = estimate?.kind === 'out'
  const facts = t(
    'auto.components.status.bar.UsageDetails.windowPassedUsed',
    '{{passed}}% of {{window}} passed · {{used}}% used',
    {
      passed: (out ? Math.floor : Math.round)(elapsedShare * 100),
      used: (out ? Math.ceil : Math.round)(wp.pool.pooledUsedPercent),
      window
    }
  )
  if (estimate?.kind === 'out') {
    return {
      verdict: t('auto.components.status.bar.UsageDetails.runningFast', 'Running fast'),
      facts,
      outcome: t('auto.components.status.bar.UsageDetails.runsOut', 'Runs out {{when}}', {
        when: formatRunOutTimestamp(estimate.at, now, intlLocale)
      })
    }
  }
  if (estimate?.kind === 'lasts') {
    return {
      verdict: t('auto.components.status.bar.UsageDetails.onTrack', 'On track'),
      facts,
      outcome: t(
        'auto.components.status.bar.UsageDetails.lastsUntilTheReset',
        'Lasts until the reset'
      )
    }
  }
  return { verdict: null, facts, outcome: null }
}
