import React from 'react'
import { Calendar } from 'lucide-react'

import { cn } from '@/lib/class-names'
import { useNowSnapshot } from '@/lib/window-activity/use-now'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'

type DueDateUrgency = 'overdue' | 'soon' | 'normal'

const DAY_TICK_INTERVAL_MS = 60_000

function selectLocalDayStartMs(nowMs: number): number {
  const d = new Date(nowMs)
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
}

function parseLocalDueDate(value: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value.trim())
  if (!match) {
    const parsed = new Date(value)
    return Number.isNaN(parsed.getTime()) ? null : parsed
  }
  const year = Number(match[1])
  const month = Number(match[2]) - 1
  const day = Number(match[3])
  return new Date(year, month, day)
}

function getDueDateUrgency(
  due: Date,
  todayStartMs: number,
  completedOrCanceled: boolean
): DueDateUrgency {
  if (completedOrCanceled) {
    return 'normal'
  }
  const diffDays = Math.round((due.getTime() - todayStartMs) / (24 * 60 * 60 * 1000))
  if (diffDays < 0) {
    return 'overdue'
  }
  if (diffDays <= 2) {
    return 'soon'
  }
  return 'normal'
}

const OVERDUE_STYLE: React.CSSProperties = {
  color: 'var(--destructive)',
  backgroundColor: 'color-mix(in srgb, var(--destructive) 12%, var(--editor-surface))',
  borderColor: 'color-mix(in srgb, var(--destructive) 35%, var(--border))'
}

const SOON_STYLE: React.CSSProperties = {
  color: 'var(--status-warning-text, var(--git-decoration-modified))',
  backgroundColor:
    'color-mix(in srgb, var(--status-warning, var(--git-decoration-modified)) 14%, var(--editor-surface))',
  borderColor:
    'color-mix(in srgb, var(--status-warning, var(--git-decoration-modified)) 35%, var(--border))'
}

function formatParsedDueDate(parsed: Date, locale: string, currentYear: number): string {
  const sameYear = parsed.getFullYear() === currentYear
  return new Intl.DateTimeFormat(locale, {
    month: 'short',
    day: 'numeric',
    ...(sameYear ? {} : { year: 'numeric' })
  }).format(parsed)
}

export function LinearDueDateBadge({
  dueDate,
  stateType,
  className
}: {
  dueDate?: string | null
  stateType?: string | null
  className?: string
}): React.JSX.Element | null {
  const locale = useIntlLocale()
  const t = useTranslate()
  const todayStartMs = useNowSnapshot(DAY_TICK_INTERVAL_MS, selectLocalDayStartMs, Boolean(dueDate))
  if (!dueDate) {
    return null
  }
  const parsed = parseLocalDueDate(dueDate)
  if (!parsed) {
    return null
  }
  const formatted = formatParsedDueDate(parsed, locale, new Date(todayStartMs).getFullYear())
  const normalizedType = (stateType ?? '').toLowerCase()
  const done =
    normalizedType === 'completed' ||
    normalizedType === 'canceled' ||
    normalizedType === 'cancelled'
  const urgency = getDueDateUrgency(parsed, todayStartMs, done)

  const style = urgency === 'overdue' ? OVERDUE_STYLE : urgency === 'soon' ? SOON_STYLE : undefined
  const ariaLabel =
    urgency === 'overdue'
      ? t('auto.components.TaskPage.linearDueDateOverdue', 'Overdue: {{value0}}', {
          value0: formatted
        })
      : urgency === 'soon'
        ? t('auto.components.TaskPage.linearDueDateSoon', 'Due soon: {{value0}}', {
            value0: formatted
          })
        : t('auto.components.TaskPage.linearDueDateNormal', 'Due {{value0}}', {
            value0: formatted
          })

  return (
    <span
      className={cn(
        'inline-flex shrink-0 items-center gap-1 rounded border border-border bg-muted/40 px-1.5 py-0.5 text-2xs font-medium leading-none text-muted-foreground',
        className
      )}
      style={style}
      title={ariaLabel}
      aria-label={ariaLabel}
    >
      <Calendar className="size-3 shrink-0 opacity-80" aria-hidden="true" />
      <span>{formatted}</span>
    </span>
  )
}
