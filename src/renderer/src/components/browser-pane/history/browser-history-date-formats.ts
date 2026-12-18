import { getIntlLocale, translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { startOfLocalDay } from '../../../../../shared/automations/scheduling/automation-cron-occurrence'

// Why cached per locale: the UI language can change while the app runs.
let historyFormats: {
  locale: string
  dateFormat: Intl.DateTimeFormat
  timeFormat: Intl.DateTimeFormat
} | null = null

export function getHistoryFormats(
  intlLocale: string = getIntlLocale()
): NonNullable<typeof historyFormats> {
  const locale = intlLocale
  if (historyFormats?.locale !== locale) {
    historyFormats = {
      locale,
      dateFormat: new Intl.DateTimeFormat(locale, { dateStyle: 'full' }),
      timeFormat: new Intl.DateTimeFormat(locale, { timeStyle: 'short' })
    }
  }
  return historyFormats
}

export function formatDayHeading(
  startsAt: number,
  now: number,
  dateFormat: Intl.DateTimeFormat,
  t: Translate = translate
): string {
  const today = startOfLocalDay(now)
  if (startsAt === today) {
    return t('browser.history.today', 'Today')
  }
  if (startsAt === startOfLocalDay(today - 1)) {
    return t('browser.history.yesterday', 'Yesterday')
  }
  return dateFormat.format(startsAt)
}
