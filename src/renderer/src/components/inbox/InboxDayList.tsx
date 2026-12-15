// The Inbox's cards under day headings: Today, Yesterday, a weekday within the week, then the date.
import { Fragment } from 'react'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { getUiWeekdayNames } from '@/i18n/weekday-names'
import { useLocalDay } from '@/lib/window-activity/use-local-day'
import { InboxList } from './InboxList'

const DAY_MS = 86_400_000

const dayFormats = new Map<string, Intl.DateTimeFormat>()

function dayFormat(locale: string, withYear: boolean): Intl.DateTimeFormat {
  const key = `${locale}\n${withYear}`
  let format = dayFormats.get(key)
  if (!format) {
    format = new Intl.DateTimeFormat(locale, {
      month: 'short',
      day: 'numeric',
      ...(withYear ? { year: 'numeric' } : {})
    })
    dayFormats.set(key, format)
  }
  return format
}

const startOfDay = (at: Date): number =>
  new Date(at.getFullYear(), at.getMonth(), at.getDate()).getTime()

function useDayLabel(): (at: number) => string {
  const t = useTranslate()
  const locale = useIntlLocale()
  const today = useLocalDay()
  const words = {
    today: t('inbox.day.today', 'Today'),
    yesterday: t('inbox.day.yesterday', 'Yesterday')
  }
  return (at) => {
    const day = new Date(at)
    // Rounded, so a day that a clock change made 23 or 25 hours long still counts as one.
    const back = Math.round((today.getTime() - startOfDay(day)) / DAY_MS)
    if (back === 0) {
      return words.today
    }
    if (back === 1) {
      return words.yesterday
    }
    if (back > 1 && back < 7) {
      const name = getUiWeekdayNames(locale)[day.getDay()] ?? ''
      return name.charAt(0).toLocaleUpperCase(locale) + name.slice(1)
    }
    return dayFormat(locale, day.getFullYear() !== today.getFullYear()).format(day)
  }
}

/** A day's heading on the cards' rail, which breaks around it. */
function InboxDayDivider({ label }: { label: string }): React.JSX.Element {
  return (
    <div role="separator" aria-label={label} className="relative z-[1] flex py-1 first:pt-0">
      <span className="ml-2.5 bg-sidebar px-1.5 text-2xs leading-4 text-muted-foreground">
        {label}
      </span>
    </div>
  )
}

/** `items` in their order, with a heading above the first and wherever the local day changes. */
export function InboxDayList<T extends { key: string }>({
  items,
  at,
  render
}: {
  items: readonly T[]
  /** The time the list is ordered by, which the heading and the card's time both read. */
  at: (item: T) => number
  render: (item: T) => React.JSX.Element
}): React.JSX.Element {
  const dayLabel = useDayLabel()
  const dayOf = (item: T): number => startOfDay(new Date(at(item)))
  return (
    <InboxList>
      {items.map((item, index) => {
        const before = index > 0 ? items[index - 1] : undefined
        const starts = !before || dayOf(before) !== dayOf(item)
        return (
          <Fragment key={item.key}>
            {starts ? <InboxDayDivider label={dayLabel(at(item))} /> : null}
            {render(item)}
          </Fragment>
        )
      })}
    </InboxList>
  )
}
