// Activity's groups, from what every row has: a project and a time, plus the session or bot that sent it.
import type { ActivityInboxGroupBy } from '#shared/agent-status/presentation/agents-view-thread-filters'
import { collectActivityGroups } from '../thread-list/activity-group-collection'

type Named = { id: string; name: string }

export type ActivityInboxGroupSource = {
  /** The source key of its project on its own host; a workspace with no project stands as its own. */
  projectKey: string | null
  at: number
  /** The agent session that sent the row; without one its project stands for it. */
  session?: Named | null
  /** A bot is one source, whichever of its chats or workspaces sent the row. */
  bot?: Named | null
}

export type ActivityInboxGroupNames = {
  project: (projectKey: string) => string
  day: (dayStart: number) => string
  noWorkspace: string
}

export type ActivityInboxGroup<Row> = { key: string; label: string; items: Row[] }

/** Local midnight, so a time-zone change moves a row to the day it now falls on. */
export function startOfLocalDay(at: number): number {
  const day = new Date(at)
  return new Date(day.getFullYear(), day.getMonth(), day.getDate()).getTime()
}

// Keys are prefixed: folds are saved in the set the agents list uses.
function groupOfSource(
  { projectKey, at, session, bot }: ActivityInboxGroupSource,
  groupBy: Exclude<ActivityInboxGroupBy, 'none'>,
  names: ActivityInboxGroupNames
): { key: string; label: string } {
  if (groupBy === 'day') {
    const day = startOfLocalDay(at)
    return { key: `inbox:day:${day}`, label: names.day(day) }
  }
  if (bot) {
    return { key: `inbox:bot:${bot.id}`, label: bot.name }
  }
  if (groupBy === 'session' && session) {
    return { key: `inbox:session:${session.id}`, label: session.name }
  }
  return projectKey
    ? { key: `inbox:${projectKey}`, label: names.project(projectKey) }
    : { key: 'inbox:none', label: names.noWorkspace }
}

/** Rows keep their order; a group sits where its first row does. */
export function groupActivityInboxRows<Row>(
  rows: readonly Row[],
  groupBy: Exclude<ActivityInboxGroupBy, 'none'>,
  sourceOf: (row: Row) => ActivityInboxGroupSource,
  names: ActivityInboxGroupNames
): ActivityInboxGroup<Row>[] {
  return collectActivityGroups(rows, (row) => groupOfSource(sourceOf(row), groupBy, names))
}
