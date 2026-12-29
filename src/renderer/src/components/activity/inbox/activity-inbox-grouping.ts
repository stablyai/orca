import { activitySourceKindOf } from '#shared/agent-status/presentation/activity-hidden-sources'
import type { ActivityInboxGroupBy } from '#shared/agent-status/presentation/agents-view-thread-filters'
import { startOfLocalDay } from '#shared/automations/scheduling/automation-cron-occurrence'
import { collectActivityGroups } from '../thread-list/activity-group-collection'
import { activityProjectKey } from './activity-source-filter'
import { withSessionStarts } from './activity-source-tree'

export type ActivityInboxGroupSource = {
  at: number
  path: readonly string[] | null
  sessionName?: string
  sessionStart?: number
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
): { key: string; label: () => string; session?: true } {
  if (groupBy === 'day') {
    const day = startOfLocalDay(at)
    return { key: `day:${day}`, label: () => names.day(day) }
  }
  if (!path) {
    return { key: 'none', label: () => names.noWorkspace }
  }
  const bySession = groupBy === 'session' && activitySourceKindOf(path[0]) !== 'bot'
  const key = (bySession && path.at(-1)) || activityProjectKey(path)
  const session = bySession && activitySourceKindOf(key) === 'session'
  return {
    key,
    label: () => (session && sessionName) || names.source(key),
    ...(session ? { session: true as const } : {})
  }
}

export function groupActivityInboxRows<Row>(
  rows: readonly Row[],
  groupBy: Exclude<ActivityInboxGroupBy, 'none'>,
  sourceOf: (row: Row) => ActivityInboxGroupSource,
  names: ActivityInboxGroupNames
): ActivityInboxGroup<Row>[] {
  const starts = new Map<string, number>()
  const groups = collectActivityGroups(rows, (row) => {
    const source = sourceOf(row)
    const group = groupOfSource(source, groupBy, names)
    if (group.session) {
      starts.set(
        group.key,
        Math.min(starts.get(group.key) ?? Infinity, source.sessionStart ?? Infinity)
      )
    }
    return group
  }).map(({ key, label, items }) => ({
    key,
    label: label(),
    items,
    startedAt: starts.get(key) ?? Infinity
  }))
  return withSessionStarts(groups, (group) => starts.has(group.key)).map(
    ({ key, label, items }) => ({ key, label, items })
  )
}
