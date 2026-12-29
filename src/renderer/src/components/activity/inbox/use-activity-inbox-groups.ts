import { useCallback, useMemo, useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import type { ActivityInboxGroupBy } from '#shared/agent-status/presentation/agents-view-thread-filters'
import type { ActivityInboxEntry } from './activity-inbox-entries'
import { useActivityInboxDayLabel } from './activity-inbox-day-label'
import { groupActivityInboxRows, type ActivityInboxGroup } from './activity-inbox-grouping'
import { activityEntryOrigin } from './activity-source-filter'
import { namedActivityRow } from './activity-source-rows'
import type { ActivitySourceFilter } from './use-activity-source-filter'

export type ActivityInboxHeading = {
  kind: 'group'
  key: string
  group: ActivityInboxGroup<ActivityInboxEntry>
  collapsed: boolean
}
export type ActivityInboxListRow = ActivityInboxEntry | ActivityInboxHeading

const NO_FOLDS: ReadonlySet<string> = new Set()

export function useActivityInboxGroups(
  entries: readonly ActivityInboxEntry[],
  groupBy: ActivityInboxGroupBy,
  { read, naming }: Pick<ActivitySourceFilter, 'read' | 'naming'>
): {
  rows: readonly ActivityInboxListRow[]
  openEntries: readonly ActivityInboxEntry[]
  toggle: (key: string) => void
} {
  const t = useTranslate()
  const dayLabel = useActivityInboxDayLabel(groupBy === 'day')
  const [folds, setFolds] = useState(NO_FOLDS)
  const toggle = useCallback(
    (key: string) =>
      setFolds((current) => {
        const next = new Set(current)
        if (!next.delete(key)) {
          next.add(key)
        }
        return next
      }),
    []
  )

  const groups = useMemo(() => {
    if (groupBy === 'none') {
      return null
    }
    const unknown = t('activityInbox.groupUnknownWorkspace', 'Unknown workspace')
    return groupActivityInboxRows(
      entries,
      groupBy,
      (entry) => {
        const origin = activityEntryOrigin(entry)
        const keys = origin && read(origin)
        const named = keys && namedActivityRow(keys, entry, t)
        return {
          at: entry.at,
          path: keys?.path ?? null,
          sessionName: named?.name,
          sessionStart: named?.at
        }
      },
      {
        source: (key) => naming.label(key) ?? unknown,
        day: dayLabel,
        noWorkspace: t('activityInbox.groupNoWorkspace', 'No workspace')
      }
    )
  }, [entries, groupBy, read, naming, dayLabel, t])

  return useMemo(() => {
    if (!groups) {
      return { rows: entries, openEntries: entries, toggle }
    }
    const rows: ActivityInboxListRow[] = []
    const openEntries: ActivityInboxEntry[] = []
    for (const group of groups) {
      const collapsed = folds.has(group.key)
      rows.push({ kind: 'group', key: `group:${group.key}`, group, collapsed })
      if (!collapsed) {
        rows.push(...group.items)
        openEntries.push(...group.items)
      }
    }
    return { rows, openEntries, toggle }
  }, [groups, entries, folds, toggle])
}
