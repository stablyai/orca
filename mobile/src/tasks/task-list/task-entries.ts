import { LINEAR_CLOSED_STATE_TYPES } from '#shared/linear/issue-types'
import { foldSearchText } from '#shared/locale-lowercase-index'
import type { TaskItem, TaskListEntry } from '../mobile-tasks-project-workspace-types'
import { taskTime } from '../item-detail/mobile-tasks-item-mapping'
import { getHostedReviewSignalTone } from '../hosted-review/mobile-hosted-check-status'
import { taskReviewAuthor } from './task-row-lines'
import type { TaskSection } from './task-streams'
import type { TaskStreamRows } from './use-task-streams'

/** When a task was opened, which orders every list; hosts that don't send it give its last change. */
export function taskOpenedAt(item: TaskItem): number {
  const opened = item.provider === 'gitlabTodo' ? '' : (item.source.createdAt ?? '')
  return taskTime(opened) || taskTime(item.updatedAt)
}

export const newestFirst = (items: readonly TaskItem[]): TaskItem[] =>
  items
    .map((item) => ({ item, at: taskOpenedAt(item) }))
    .sort((a, b) => b.at - a.at)
    .map(({ item }) => item)

/** A review its author has to act on: conflicts, failed checks or requested changes. */
function reviewIsStuck(item: TaskItem): boolean {
  if (item.provider === 'gitlabTodo') {
    return STUCK_TODOS.has(item.source.actionName)
  }
  if (item.provider !== 'github' && item.provider !== 'gitlab') {
    return false
  }
  return (
    item.source.mergeable === 'CONFLICTING' ||
    getHostedReviewSignalTone(item.source, 'checks') === 'danger' ||
    getHostedReviewSignalTone(item.source, 'review') === 'danger'
  )
}

const STUCK_TODOS: ReadonlySet<string> = new Set([
  'build_failed',
  'unmergeable',
  'review_changes_requested'
])

// GitLab's to-dos arrive as one list; what each asks says whose turn it is.
const TODO_SECTIONS: Readonly<Record<string, TaskSection>> = {
  review_requested: 'review',
  approval_required: 'review',
  added_approver: 'review',
  build_failed: 'mine',
  unmergeable: 'mine',
  merge_train_removed: 'mine',
  ok_to_merge: 'mine',
  review_submitted: 'mine',
  review_approved: 'mine',
  review_changes_requested: 'mine'
}

// A to-do's URL names its comment (#note_…) or the Pipelines tab, so its target is told by number.
function targetKey(item: TaskItem): string {
  if (item.provider !== 'gitlabTodo') {
    return item.key
  }
  const { projectPath, targetType, targetIid, targetUrl } = item.source
  // GitLab names one issue by either type.
  const type = targetType === 'WorkItem' ? 'Issue' : targetType
  return projectPath && targetIid != null
    ? `${projectPath} ${type} ${targetIid}`
    : targetUrl.split('#')[0]
}

const sectionOf = (stream: TaskStreamRows, item: TaskItem): TaskSection =>
  stream.section ??
  (item.provider === 'gitlabTodo' ? TODO_SECTIONS[item.source.actionName] : undefined) ??
  'assigned'

const matches = (item: TaskItem, section: TaskSection, words: readonly string[]): boolean => {
  const author = (section === 'review' && taskReviewAuthor(item)) || ''
  const text = foldSearchText(`${item.title} ${item.subtitle} ${author}`)
  return words.every((word) => text.includes(word))
}

/** For you: what waits on your review, your own pull requests with stuck ones first, then what's assigned to you. */
export function forYouSections(
  streams: readonly TaskStreamRows[],
  searchText: string
): Record<TaskSection, TaskItem[]> {
  const words = foldSearchText(searchText).split(/\s+/).filter(Boolean)
  const rows: Record<TaskSection, TaskItem[]> = { review: [], mine: [], assigned: [] }
  // One merge request can carry several to-dos; it shows once, where it asks most of you.
  const seen = new Set<string>()
  for (const section of ['review', 'mine', 'assigned'] as const) {
    const items = streams
      .flatMap((stream) =>
        stream.items.filter(
          (item) =>
            sectionOf(stream, item) === section &&
            !(item.provider === 'linear' && LINEAR_CLOSED.has(item.source.state.type))
        )
      )
      .filter((item) => matches(item, section, words))
    for (const item of [...items.filter(reviewIsStuck), ...items]) {
      const key = targetKey(item)
      if (!seen.has(key)) {
        seen.add(key)
        rows[section].push(item)
      }
    }
  }
  const mine = newestFirst(rows.mine)
  return {
    review: newestFirst(rows.review),
    mine: [...mine.filter(reviewIsStuck), ...mine.filter((item) => !reviewIsStuck(item))],
    assigned: newestFirst(rows.assigned)
  }
}

/**
 * GitHub's ordered rows with the other sources' among them, newest first. While GitHub has pages to
 * come, rows older than its last wait for them, so loading more only ever adds below.
 */
export function mergeWithGitHub(
  github: readonly TaskItem[],
  others: readonly TaskItem[],
  githubHasMore: boolean
): TaskItem[] {
  const reached = githubHasMore && github.length > 0 ? taskOpenedAt(github.at(-1)!) : 0
  const merged: TaskItem[] = []
  let next = 0
  for (const item of newestFirst(others)) {
    const at = taskOpenedAt(item)
    // One opened at that same moment may still have GitHub rows to come before it.
    if (at <= reached) {
      break
    }
    while (next < github.length && taskOpenedAt(github[next]!) >= at) {
      merged.push(github[next]!)
      next += 1
    }
    merged.push(item)
  }
  return [...merged, ...github.slice(next)]
}

/** Previously shown non-GitHub rows omitted behind GitHub's current page watermark, newest first. */
export function missingKeptOtherEntries(
  entries: readonly TaskListEntry[],
  others: readonly TaskItem[],
  keepKeys: ReadonlySet<string>
): TaskListEntry[] {
  if (keepKeys.size === 0 || others.length === 0) {
    return []
  }
  const seen = new Set(entries.map((entry) => entry.key))
  const missing: TaskItem[] = []
  for (const item of others) {
    if (keepKeys.has(item.key) && !seen.has(item.key)) {
      seen.add(item.key)
      missing.push(item)
    }
  }
  return missing.length === 0 ? [] : itemEntries(newestFirst(missing))
}

/** The other sources' rows that belong on an Issues or Pull requests tab. */
export function otherSourceItems(
  streams: readonly TaskStreamRows[],
  tab: 'issues' | 'prs',
  state: 'open' | 'merged' | 'closed'
): TaskItem[] {
  return streams.flatMap((stream) =>
    stream.items.filter((item) => {
      if (item.provider === 'gitlab') {
        return (item.source.type === 'mr') === (tab === 'prs')
      }
      if (item.provider === 'gitea') {
        return (item.source.type === 'pr') === (tab === 'prs') && item.source.state === state
      }
      // A typed search answers with tasks in any state.
      if (item.provider === 'linear') {
        const closed = LINEAR_CLOSED.has(item.source.state.type)
        return closed === (state !== 'open')
      }
      if (item.provider === 'jira') {
        const category = item.source.status.categoryKey
        if (!stream.query && category === 'undefined') {
          return (stream.jiraFilter === 'done') === (state !== 'open')
        }
        return (category === 'done') === (state !== 'open')
      }
      return true
    })
  )
}

const LINEAR_CLOSED: ReadonlySet<string> = new Set(LINEAR_CLOSED_STATE_TYPES)

export const itemEntries = (items: readonly TaskItem[]): TaskListEntry[] =>
  items.map((item) => ({ type: 'item', key: item.key, item }))

/** A For you section; only what waits on your review is counted. */
export function sectionEntries(
  section: TaskSection,
  label: string,
  items: readonly TaskItem[]
): TaskListEntry[] {
  return items.length === 0
    ? []
    : [
        {
          type: 'section',
          key: `section:${section}`,
          label,
          ...(section === 'review' ? { count: items.length } : {})
        },
        ...items.map((item) => ({ type: 'item' as const, key: item.key, item, section }))
      ]
}

/** Rows bucketed by project key and ordered by project name then key, preserving each bucket's row order. */
export function projectEntries(
  items: readonly TaskItem[],
  project: (item: TaskItem) => { key: string; label: string }
): TaskListEntry[] {
  if (items.length === 0) {
    return []
  }
  const collator = new Intl.Collator(undefined, { sensitivity: 'base' })
  const buckets = new Map<string, { meta: { key: string; label: string }; rows: TaskItem[] }>()
  for (const item of items) {
    const meta = project(item)
    const bucket = buckets.get(meta.key)
    if (bucket) {
      bucket.rows.push(item)
    } else {
      buckets.set(meta.key, { meta, rows: [item] })
    }
  }
  return [...buckets.values()]
    .sort(
      (left, right) =>
        collator.compare(left.meta.label, right.meta.label) ||
        (left.meta.key < right.meta.key ? -1 : left.meta.key > right.meta.key ? 1 : 0)
    )
    .flatMap(({ meta, rows }) => [
      { type: 'section' as const, key: `section:${meta.key}`, label: meta.label },
      ...itemEntries(rows)
    ])
}
