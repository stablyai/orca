import { useCallback, useMemo } from 'react'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { getUiWeekdayNames } from '@/i18n/weekday-names'
import { useLocalDayKey, useLocalDayStart } from '@/lib/window-activity/use-now'

const DAY_MS = 86_400_000

export function useActivityInboxDayLabel(enabled: boolean): (dayStart: number) => string {
  const t = useTranslate()
  const locale = useIntlLocale()
  const start = useLocalDayStart(enabled)
  const dayKey = useLocalDayKey(enabled)
  // Made per day, zone and language: a format keeps the time zone it was made in.
  const today = useMemo(
    () => ({ start, dayKey, locale, formats: new Map<boolean, Intl.DateTimeFormat>() }),
    [start, dayKey, locale]
  )
  return useCallback(
    (dayStart: number): string => {
      const day = new Date(dayStart)
      // Rounded, so a day that a clock change made 23 or 25 hours long still counts as one.
      const back = Math.round((today.start - dayStart) / DAY_MS)
      if (back === 0) {
        return t('activityInbox.day.today', 'Today')
      }
      if (back === 1) {
        return t('activityInbox.day.yesterday', 'Yesterday')
      }
      if (back > 1 && back < 7) {
        const name = getUiWeekdayNames(locale)[day.getDay()] ?? ''
        return name.charAt(0).toLocaleUpperCase(locale) + name.slice(1)
      }
      const withYear = day.getFullYear() !== new Date(today.start).getFullYear()
      let format = today.formats.get(withYear)
      if (!format) {
        format = new Intl.DateTimeFormat(locale, {
          month: 'short',
          day: 'numeric',
          ...(withYear ? { year: 'numeric' } : {})
        })
        today.formats.set(withYear, format)
      }
      return format.format(day)
    },
    [t, locale, today]
  )
}
