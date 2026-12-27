// Pure source filter and counts for Activity rows. Rows reach it through their workspace, so any row kind
// that names a `worktreeId` filters the same way.
import type { ActivitySourceKeys, ActivitySourceOrigin } from './activity-source-keys'
import { botSourceOrigin } from './activity-source-keys'
import type { ActivityInboxEntry } from './activity-inbox-entries'

export function activityEntryOrigin(entry: ActivityInboxEntry): ActivitySourceOrigin | null {
  switch (entry.kind) {
    case 'agent':
      return {
        worktreeId: entry.thread.worktree.id,
        hostId: entry.thread.worktree.hostId,
        bot: entry.bot
      }
    case 'item':
      return botSourceOrigin(entry.bot)
    case 'access':
      return entry.bot ? botSourceOrigin(entry.bot) : null
  }
}

export function isActivitySourceHidden(
  keys: Pick<ActivitySourceKeys, 'project' | 'session'>,
  hidden: ReadonlySet<string>
): boolean {
  return hidden.has(keys.project) || (keys.session !== null && hidden.has(keys.session))
}

/** Rows of unhidden sources, narrowed to one project when `selected`. A row with no source always shows. */
export function filterActivityBySource<T>(
  rows: readonly T[],
  keysOf: (row: T) => ActivitySourceKeys | null,
  hidden: ReadonlySet<string>,
  selected: string | null = null
): T[] {
  return rows.filter((row) => {
    const keys = keysOf(row)
    if (!keys) {
      return selected === null
    }
    return !isActivitySourceHidden(keys, hidden) && (!selected || keys.project === selected)
  })
}

export type ActivitySourceNode = {
  key: string
  label: string
  count: number
  bot: ActivitySourceKeys['bot']
  sessions: { key: string; label: string; count: number }[]
}

/**
 * Every project and session with a row, plus every hidden one so it can be shown again, each with its row
 * count. Alphabetical, so rows hold still while the list reorders behind the open menu.
 */
export function activitySourceTree(
  rows: readonly ActivitySourceKeys[],
  hiddenRows: readonly ActivitySourceKeys[],
  hidden: ReadonlySet<string>,
  label: (key: string, keys: ActivitySourceKeys | null) => string
): ActivitySourceNode[] {
  const projects = new Map<string, ActivitySourceNode>()
  const add = (keys: ActivitySourceKeys, step: number): void => {
    let project = projects.get(keys.project)
    if (!project) {
      project = {
        key: keys.project,
        label: label(keys.project, keys),
        count: 0,
        bot: keys.bot,
        sessions: []
      }
      projects.set(keys.project, project)
    }
    project.count += step
    if (keys.session === null) {
      return
    }
    let session = project.sessions.find((held) => held.key === keys.session)
    if (!session) {
      session = { key: keys.session, label: label(keys.session, keys), count: 0 }
      project.sessions.push(session)
    }
    session.count += step
  }
  rows.forEach((keys) => add(keys, 1))
  hiddenRows.forEach((keys) => add(keys, 0))
  // A hidden source Orca no longer resolves still needs a row to tick it back.
  for (const key of hidden) {
    const listed =
      projects.has(key) ||
      Array.from(projects.values()).some((project) => project.sessions.some((s) => s.key === key))
    if (!listed) {
      projects.set(key, { key, label: label(key, null), count: 0, bot: null, sessions: [] })
    }
  }
  const byLabel = (a: { label: string }, b: { label: string }): number =>
    a.label.localeCompare(b.label)
  return Array.from(projects.values(), (project) => ({
    ...project,
    sessions: project.sessions.toSorted(byLabel)
  })).sort(byLabel)
}
