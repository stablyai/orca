import { activitySourceKindOf } from '#shared/agent-status/presentation/activity-hidden-sources'
import type { ActivityInboxGroupBy } from '#shared/agent-status/presentation/agents-view-thread-filters'
import { startOfLocalDay } from '#shared/automations/scheduling/automation-cron-occurrence'
import { collectActivityGroups } from '../thread-list/activity-group-collection'
import { activityProjectKey } from './activity-source-filter'

export type ActivityInboxGroupSource = {
  at: number
  path: readonly string[] | null
  sessionName?: string
}

export type ActivityInboxGroupNames = {
  source: (key: string) => string
  day: (dayStart: number) => string
  noWorkspace: string
}

export type ActivityInboxGroup<Row> = { key: string; label: string; items: Row[] }

function groupOfSource(
  { at, path, sessionName }: ActivityInboxGroupSource,
  groupBy: Exclude<ActivityInboxGroupBy, 'none'>,
  names: ActivityInboxGroupNames
): { key: string; label: () => string } {
  if (groupBy === 'day') {
    const day = startOfLocalDay(at)
    return { key: `day:${day}`, label: () => names.day(day) }
  }
  if (!path) {
    return { key: 'none', label: () => names.noWorkspace }
  }
  const bySession = groupBy === 'session' && activitySourceKindOf(path[0]) !== 'bot'
  const key = (bySession && path.at(-1)) || activityProjectKey(path)
  return {
    key,
    label: () =>
      (bySession && activitySourceKindOf(key) === 'session' && sessionName) || names.source(key)
  }
}

export function groupActivityInboxRows<Row>(
  rows: readonly Row[],
  groupBy: Exclude<ActivityInboxGroupBy, 'none'>,
  sourceOf: (row: Row) => ActivityInboxGroupSource,
  names: ActivityInboxGroupNames
): ActivityInboxGroup<Row>[] {
  return collectActivityGroups(rows, (row) => groupOfSource(sourceOf(row), groupBy, names)).map(
    ({ key, label, items }) => ({ key, label: label(), items })
  )
}
