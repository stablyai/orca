// A day's heading: Today, Yesterday, a weekday within the week, then the date.
import { useCallback } from 'react'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { getUiWeekdayNames } from '@/i18n/weekday-names'
import { useLocalDay } from '@/lib/window-activity/use-local-day'

const DAY_MS = 86_400_000

// A format keeps the time zone it was made in; `useLocalDay` gives a new Date when the zone changes.
const formatsByDay = new WeakMap<Date, Map<string, Intl.DateTimeFormat>>()

function dayFormat(today: Date, locale: string, withYear: boolean): Intl.DateTimeFormat {
  const formats = formatsByDay.get(today) ?? new Map<string, Intl.DateTimeFormat>()
  formatsByDay.set(today, formats)
  const key = `${locale}\n${withYear}`
  let format = formats.get(key)
  if (!format) {
    format = new Intl.DateTimeFormat(locale, {
      month: 'short',
      day: 'numeric',
      ...(withYear ? { year: 'numeric' } : {})
    })
    formats.set(key, format)
  }
  return format
}

/** Takes a day's local midnight; `today` changes with the day and the time zone. */
export function useActivityInboxDayLabel(): (dayStart: number) => string {
  const t = useTranslate()
  const locale = useIntlLocale()
  const today = useLocalDay()
  const label = useCallback(
    (dayStart: number): string => {
      const day = new Date(dayStart)
      // Rounded, so a day that a clock change made 23 or 25 hours long still counts as one.
      const back = Math.round((today.getTime() - dayStart) / DAY_MS)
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
      return dayFormat(today, locale, day.getFullYear() !== today.getFullYear()).format(day)
    },
    [t, locale, today]
  )
  return label
}
