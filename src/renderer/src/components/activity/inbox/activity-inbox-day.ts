// Day headings of a list ordered by time: Today, Yesterday, a weekday within the week, then the date.
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { getUiWeekdayNames } from '@/i18n/weekday-names'
import { useNow } from '@/lib/window-activity/use-now'

const DAY_MS = 86_400_000

export const startOfLocalDay = (at: number): number => new Date(at).setHours(0, 0, 0, 0)

export function useActivityDayLabel(): (at: number) => string {
  const t = useTranslate()
  const locale = useIntlLocale()
  const today = startOfLocalDay(useNow(60_000))
  return (at) => {
    const day = new Date(at)
    // Rounded, so a day that a clock change made 23 or 25 hours long still counts as one.
    const back = Math.round((today - startOfLocalDay(at)) / DAY_MS)
    if (back === 0) {
      return t('activityInbox.today', 'Today')
    }
    if (back === 1) {
      return t('activityInbox.yesterday', 'Yesterday')
    }
    if (back > 1 && back < 7) {
      const name = getUiWeekdayNames(locale)[day.getDay()] ?? ''
      return name.charAt(0).toLocaleUpperCase(locale) + name.slice(1)
    }
    return day.toLocaleDateString(locale, {
      month: 'short',
      day: 'numeric',
      ...(day.getFullYear() === new Date(today).getFullYear() ? {} : { year: 'numeric' })
    })
  }
}
