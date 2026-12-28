import { CalendarClock, CalendarDays } from 'lucide-react'
import { uiDateTimeFormat } from '@/i18n/ui-intl-formatters'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { useNowSnapshot } from '@/lib/window-activity/use-now'
import { LINEAR_CLOSED_STATE_TYPES } from '../../../../../../shared/linear/issue-types'

const MONTH_DAY: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric' }
const WITH_YEAR: Intl.DateTimeFormatOptions = { ...MONTH_DAY, year: 'numeric' }

function localMidnight(now: number): number {
  return new Date(now).setHours(0, 0, 0, 0)
}

function linearIssueDueDate(
  value: string | null | undefined,
  stateType: string,
  today: number,
  locale: string
) {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return null
  }
  // Linear sends a calendar day. Parsing the string as UTC would shift it west of UTC.
  const [year, month, day] = value.split('-').map(Number)
  const date = new Date(year, month - 1, day)
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) {
    return null
  }
  const format = year === new Date(today).getFullYear() ? MONTH_DAY : WITH_YEAR
  return {
    value,
    label: uiDateTimeFormat(format, locale).format(date),
    isOverdue: date.getTime() < today && !LINEAR_CLOSED_STATE_TYPES.includes(stateType)
  }
}

export function LinearIssueDueDate({
  dueDate,
  stateType,
  expanded = false
}: {
  dueDate?: string | null
  stateType: string
  expanded?: boolean
}): React.JSX.Element | null {
  const t = useTranslate()
  const locale = useIntlLocale()
  const today = useNowSnapshot(60_000, localMidnight, Boolean(dueDate))
  const due = linearIssueDueDate(dueDate, stateType, today, locale)
  if (!due) {
    return null
  }
  const Icon = due.isOverdue ? CalendarClock : CalendarDays
  const title = due.isOverdue
    ? t('auto.components.TaskPage.linearOverdue', 'Overdue · {{date}}', { date: due.label })
    : t('auto.components.TaskPage.linearDueDate', 'Due {{date}}', { date: due.label })
  return (
    <time
      dateTime={due.value}
      title={title}
      aria-label={title}
      className={cn(
        'inline-flex shrink-0 items-center whitespace-nowrap',
        expanded ? 'min-h-9 gap-2 px-2 text-sm' : 'gap-1 text-2xs',
        due.isOverdue ? 'font-medium text-destructive' : 'text-muted-foreground'
      )}
    >
      <Icon aria-hidden className={expanded ? 'size-4' : 'size-3'} />
      {expanded ? title : due.label}
    </time>
  )
}
