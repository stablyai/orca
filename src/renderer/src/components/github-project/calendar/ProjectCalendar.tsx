import React, { useLayoutEffect, useRef } from 'react'
import 'temporal-polyfill/global'
import { createCalendar, createViewMonthGrid, createViewWeek } from '@schedule-x/calendar'
import '@schedule-x/theme-default/dist/index.css'
import './project-calendar.css'
import { useDocumentDarkTheme } from '@/hooks/theme/use-document-dark-theme'
import { useIntlLocale } from '@/i18n/use-translate'
import type { VisibleProjectTable } from '../view/project-row-filtering'
import type { GitHubProjectRow } from '../../../../../shared/github/projects/project-types'
import {
  getRoadmapSpan,
  localTodayAsUtcMidnightMs,
  resolveRoadmapDateSource,
  ROADMAP_DAY_MS
} from '../../../../../shared/github/projects/project-roadmap-timeline'

function calendarDate(ms: number): Temporal.PlainDate {
  return Temporal.PlainDate.from(new Date(ms).toISOString().slice(0, 10))
}

export default function ProjectCalendar({
  table,
  onOpenDialog
}: {
  table: VisibleProjectTable
  onOpenDialog: (row: GitHubProjectRow) => void
}): React.JSX.Element {
  const host = useRef<HTMLDivElement>(null)
  const instance = useRef<ReturnType<typeof createCalendar> | null>(null)
  const isDark = useDocumentDarkTheme()
  const locale = useIntlLocale()
  const selectedDate = useRef(calendarDate(localTodayAsUtcMidnightMs()))

  useLayoutEffect(() => {
    const element = host.current
    if (!element) {
      return
    }
    const source = resolveRoadmapDateSource(table.selectedView, table.rows)
    const events = table.rows.flatMap((row) => {
      const span = source && getRoadmapSpan(row, source)
      if (!span) {
        return []
      }
      return [
        {
          id: row.id,
          title: row.content.title,
          start: calendarDate(span.startMs),
          end: calendarDate(span.endMs - ROADMAP_DAY_MS)
        }
      ]
    })
    const calendar = createCalendar({
      views: [createViewMonthGrid(), createViewWeek()],
      selectedDate: selectedDate.current,
      locale: locale.startsWith('zh') ? 'zh-CN' : 'en-US',
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      isResponsive: false,
      monthGridOptions: { nEventsPerDay: 4 },
      events,
      callbacks: {
        onSelectedDateUpdate: (date) => {
          selectedDate.current = date
        },
        onEventClick: ({ id }) => {
          const row = table.rows.find((item) => item.id === id)
          if (row) {
            onOpenDialog(row)
          }
        }
      }
    })
    calendar.render(element)
    instance.current = calendar
    return () => {
      instance.current = null
      calendar.destroy()
    }
  }, [table, locale, onOpenDialog])

  // Sync new instances and theme changes without resetting Schedule-X navigation.
  useLayoutEffect(() => {
    instance.current?.setTheme(isDark ? 'dark' : 'light')
  })

  return (
    <div
      ref={host}
      data-project-calendar=""
      className="min-h-0 min-w-0 flex-1 overflow-auto scrollbar-sleek p-3"
    />
  )
}
