import { groupedBy } from '#shared/collections/grouped-by'
import { getWorktreeHostIdentity } from '#shared/worktree/host-qualified-identity'
import type { Worktree } from '#shared/worktree/types'
import type { UnifiedSidebarView } from '#shared/settings/unified-sidebar-view'
import type { SidebarThread } from '../thread-record'
import {
  arrangeThreadListProjects,
  type ThreadListCatalog,
  type ThreadListContent,
  type ThreadListHeading
} from './thread-list-projects'
import type { ThreadListLanes } from './use-thread-list-lanes'
import {
  sortThreads,
  threadDoneAt,
  threadReturnedAt,
  threadSentAt,
  type ThreadRecords
} from './thread-sort'
import { threadMark, worstThreadMark, type ThreadMark } from './thread-mark'

export type ThreadListHeader = ThreadListHeading & {
  kind: 'header'
  folded: boolean
  /** What a folded heading hides. */
  mark?: ThreadMark
  count?: number
}

type ThreadListLine =
  /** The space above a heading, apart from it so a pinned heading sits flush. */
  | { kind: 'gap'; key: string }
  | { kind: 'thread'; key: string; thread: SidebarThread; archived: boolean }
  | { kind: 'more'; key: string; open: boolean }
  | { kind: 'workspace'; key: string; worktree: Worktree }

/** `depth` is its heading's. */
export type ThreadListRow = ThreadListHeader | (ThreadListLine & { depth: number })

// Opens on request, unlike a project, so its stored key means open.
export const ARCHIVED_GROUP_KEY = 'threads:archived'
/** The folds under which no heading hides a row. */
export const EVERY_HEADING_OPEN: ReadonlySet<string> = new Set([ARCHIVED_GROUP_KEY])

const MAX_THREADS = 6

export const workspaceRowKey = (worktree: Worktree) =>
  `workspace:${getWorktreeHostIdentity(worktree)}`

/** The first six, and past them any thread with something to say and the one in front. */
function capThreads(
  threads: readonly SidebarThread[],
  frontKey: string | undefined
): readonly SidebarThread[] {
  const kept = new Set(
    threads.filter((thread) => thread.paneKey === frontKey || threadMark(thread))
  )
  for (const thread of threads) {
    if (kept.size >= MAX_THREADS) {
      break
    }
    kept.add(thread)
  }
  // Hiding a single row saves nothing over the line that says so.
  return threads.length - kept.size < 2 ? threads : threads.filter((thread) => kept.has(thread))
}

/** Done comes last, and is drawn apart from the list. */
export function splitDoneRows(rows: ThreadListRow[]): {
  listed: ThreadListRow[]
  done: ThreadListRow[]
} {
  const at = rows.findIndex((row) => row.key === ARCHIVED_GROUP_KEY)
  return at === -1
    ? { listed: rows, done: [] }
    : { listed: rows.slice(0, at), done: rows.slice(at) }
}

/** The workspace cards' projects and project groups, then threads without a project, or the cards'
 *  lanes; then Archived. */
export function buildThreadListRows(
  args: ThreadListContent & {
    archived: readonly SidebarThread[]
    records: ThreadRecords
    archivedLabel: string
    noProjectLabel: string
    groupBy: UnifiedSidebarView['threadGroupBy']
    /** Set while the threads sit under a status or pull request lane. */
    lanes: ThreadListLanes | null
    folded: ReadonlySet<string>
    /** Keys of the "more" rows the user opened. */
    opened: ReadonlySet<string>
    frontKey: string | undefined
    /** The workspace you are in, when it has no thread. */
    currentWorkspace: Worktree | undefined
    catalog: ThreadListCatalog
  }
): ThreadListRow[] {
  const rows: ThreadListRow[] = []
  const { lanes, records } = args
  const byProject = args.groupBy === 'repo'
  let depth = 0
  const addLine = (line: ThreadListLine) => rows.push({ ...line, depth })
  const addThreads = (threads: readonly SidebarThread[], archived = false): void => {
    for (const thread of threads) {
      addLine({ kind: 'thread', key: thread.paneKey, thread, archived })
    }
  }
  const addCurrentWorkspace = (workspaces: readonly Worktree[]): void => {
    const worktree = args.currentWorkspace
    if (worktree && workspaces.includes(worktree)) {
      addLine({ kind: 'workspace', key: workspaceRowKey(worktree), worktree })
    }
  }
  const addHeader = (header: Omit<ThreadListHeader, 'kind'>): void => {
    depth = header.depth
    if (rows.length > 0) {
      addLine({ kind: 'gap', key: `${header.key}:gap` })
    }
    rows.push({ kind: 'header', ...header })
  }
  const addGroup = (
    heading: ThreadListHeading,
    { threads, workspaces }: ThreadListContent,
    under = threads
  ): boolean => {
    const folded = args.folded.has(heading.key)
    addHeader({
      ...heading,
      folded,
      count: args.groupBy === 'agent-status' ? threads.length + workspaces.length : undefined,
      mark: folded && !heading.agentStatus ? worstThreadMark(under) : undefined
    })
    if (folded) {
      return false
    }
    const moreKey = `${heading.key}:more`
    const capped = capThreads(threads, args.frontKey)
    const open = args.opened.has(moreKey)
    addThreads(open ? threads : capped)
    if (threads.length > capped.length) {
      addLine({ kind: 'more', key: moreKey, open })
    }
    addCurrentWorkspace(workspaces)
    return true
  }

  const sentAt = threadSentAt(records)
  const timeOf = lanes || byProject ? sentAt : threadReturnedAt(records)
  const threads = sortThreads(args.threads, timeOf)
  if (lanes) {
    const threadsByLane = groupedBy(threads, (thread) => lanes.keyOf(thread.worktree, thread))
    const { currentWorkspace } = args
    const currentLane = currentWorkspace && lanes.keyOf(currentWorkspace)
    for (const heading of lanes.headings) {
      const own = threadsByLane.get(heading.key) ?? []
      const workspaces = currentWorkspace && currentLane === heading.key ? [currentWorkspace] : []
      if (own.length > 0 || workspaces.length > 0) {
        addGroup(heading, { threads: own, workspaces })
      }
    }
  } else if (!byProject) {
    addThreads(threads)
    addCurrentWorkspace(args.workspaces)
  } else {
    const content = { threads, workspaces: args.workspaces }
    const { noProject, walk } = arrangeThreadListProjects(content, args.catalog, sentAt)
    walk(addGroup)
    const { workspaces } = noProject
    if (
      noProject.threads.length > 0 ||
      workspaces.some((worktree) => worktree === args.currentWorkspace)
    ) {
      addGroup({ key: 'threads:no-project', label: args.noProjectLabel, depth: 0 }, noProject)
    }
  }
  if (args.archived.length > 0) {
    const folded = !args.folded.has(ARCHIVED_GROUP_KEY)
    const count = args.archived.length
    depth = 0
    rows.push({
      kind: 'header',
      key: ARCHIVED_GROUP_KEY,
      label: args.archivedLabel,
      depth,
      folded,
      count
    })
    if (!folded) {
      addThreads(sortThreads(args.archived, threadDoneAt(records)), true)
    }
  }
  return rows
}
